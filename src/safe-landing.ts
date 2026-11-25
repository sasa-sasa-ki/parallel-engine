import { emptyUsage, type UsageObservation, type UsageSource } from "./usage-observation.ts";

export const landingReserves = { checkpoint: 4_000, reconcile: 12_000, release: 16_000 } as const;
export type LandingScope = keyof typeof landingReserves;

const states = ["NORMAL", "CAUTION", "PREPARE", "LANDING"] as const;
export type LandingState = (typeof states)[number] | "CHECKPOINTED";
export type LandingPolicy = {
  cautionPct: number;
  preparePct: number;
  landingPct: number;
  reserveTokens?: number;
  maxContextAgeMs: number;
  maxRateAgeMs: number;
};
export const defaultLandingPolicy: Readonly<LandingPolicy> = {
  cautionPct: 70, preparePct: 85, landingPct: 90,
  maxContextAgeMs: 15 * 60_000, maxRateAgeMs: 5 * 60_000,
};
export type StageBudget = {
  additionalContextTokens: number;
  toolCalls: number;
  contextTokensPerTool: number;
  durationMinutes: number;
  expectedGoalTokens?: number;
  landingScope?: LandingScope;
};

export function assessLanding(usage: UsageObservation, stage: StageBudget | null = null,
  policy: LandingPolicy = defaultLandingPolicy, now = Date.now(),
  goal?: { observedAt: string; status: string; tokenBudget: number | null; tokensUsed: number } | null) {
  const { cautionPct, preparePct, landingPct, reserveTokens: fixedReserve, maxContextAgeMs, maxRateAgeMs } = policy;
  if (!(0 < cautionPct && cautionPct < preparePct && preparePct < landingPct && landingPct <= 100)
    || ![fixedReserve ?? landingReserves.checkpoint, maxContextAgeMs, maxRateAgeMs].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("invalid landing policy");
  }
  if (stage && (![stage.additionalContextTokens, stage.toolCalls, stage.contextTokensPerTool, stage.durationMinutes]
    .every(n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER)
    || !Number.isSafeInteger(stage.toolCalls)
    || (stage.landingScope !== undefined && !Object.hasOwn(landingReserves, stage.landingScope))
    || (stage.expectedGoalTokens !== undefined && (!Number.isSafeInteger(stage.expectedGoalTokens) || stage.expectedGoalTokens < 0))))
    throw new Error("invalid stage budget");

  const reasons: string[] = [];
  let level = 0;
  const floor = (next: number, reason: string) => { level = Math.max(level, next); reasons.push(reason); };
  const fresh = (time: string, maxAge: number) => {
    const age = now - Date.parse(time);
    return age >= 0 && age <= maxAge;
  };
  const context = usage.context && fresh(usage.context.observedAt, maxContextAgeMs) ? usage.context : null;
  const rates = (["shortTerm", "longTerm"] as const).map(key => {
    const window = usage[key];
    const valid = window && fresh(window.observedAt, maxRateAgeMs) && (!window.resetsAt || Date.parse(window.resetsAt) > now);
    return { key, window: valid ? window : null, hadObservation: !!window };
  });
  const checkPct = (source: string, usedPct: number) => {
    if (usedPct >= landingPct) floor(3, `${source}:landing-threshold`);
    else if (usedPct >= preparePct) floor(2, `${source}:prepare-threshold`);
    else if (usedPct >= cautionPct) floor(1, `${source}:caution-threshold`);
  };
  if (context) checkPct("context", context.usedPct);
  else floor(1, usage.context ? "context:expired" : "context:unavailable");
  for (const { key, window, hadObservation } of rates) {
    if (!window) {
      floor(1, `${key}:${hadObservation ? "expired" : "unavailable"}`);
      continue;
    }
    checkPct(key, window.usedPct);
    const trend = usage.rateTrends?.[key];
    if (!trend || !fresh(trend.observedAt, maxRateAgeMs) || trend.intervalMs <= 0) continue;
    // A rapid decline stays visible across repeated identical readings, until the sample ages out.
    if (trend.increasePct >= 10 && trend.intervalMs <= 300_000) floor(3, `${key}:rapid-decline`);
    const minutesBeforeReset = window.resetsAt ? (Date.parse(window.resetsAt) - now) / 60_000 : 0;
    const horizon = Math.min(stage?.durationMinutes ?? 0, minutesBeforeReset);
    if (horizon > 0 && trend.intervalMs >= 5_000) {
      const projected = window.usedPct + trend.increasePct * 60_000 / trend.intervalMs * horizon;
      if (projected >= landingPct) floor(3, `${key}:stage-forecast`);
      else if (projected >= preparePct) floor(2, `${key}:stage-forecast`);
    }
  }
  if (usage.limitReportedAt && fresh(usage.limitReportedAt, maxRateAgeMs)) floor(3, "service:limit-reported");

  const growth = context && usage.contextGrowth && fresh(usage.contextGrowth.observedAt, maxContextAgeMs)
    && usage.contextGrowth.intervalMs >= 5_000 ? usage.contextGrowth : null;
  const stageTokens = stage ? Math.ceil(Math.max(
    stage.additionalContextTokens + stage.toolCalls * stage.contextTokensPerTool,
    (growth?.tokensPerMinute ?? 0) * stage.durationMinutes,
  )) : null;
  const currentGoal = goal && fresh(goal.observedAt, maxContextAgeMs) ? goal : null;
  const goalTokensLeft = currentGoal?.tokenBudget == null ? null : Math.max(0, currentGoal.tokenBudget - currentGoal.tokensUsed);
  if (currentGoal?.status === "budgetLimited" || (currentGoal?.status === "active" && goalTokensLeft === 0))
    floor(3, "goal:budget-exhausted");

  const largeStage = stageTokens !== null && stageTokens >= (fixedReserve ?? landingReserves.checkpoint);
  if (largeStage) {
    if (!context) floor(2, "context:large-stage-without-observation");
    if (rates.some(rate => !rate.window)) floor(2, "rate:large-stage-without-observation");
  }
  if (context && growth && fresh(growth.observedAt, 120_000) && growth.intervalMs <= 120_000
    && growth.tokensPerMinute * growth.intervalMs / 60_000 >= context.limitTokens * 0.15
    && context.remainingTokens <= (fixedReserve ?? landingReserves.release) + growth.tokensPerMinute)
    floor(3, "context:rapid-decline");

  const minimumReserve = landingReserves[stage?.landingScope ?? "checkpoint"];
  const reserveTokens = fixedReserve ?? Math.max(minimumReserve,
    level === 3 ? landingReserves.release
      : level === 2 || largeStage ? landingReserves.reconcile : landingReserves.checkpoint);
  const requiredTokens = reserveTokens + (stageTokens ?? 0);
  if (!Number.isSafeInteger(requiredTokens)) throw new Error("stage budget exceeds safe integer precision");
  if (context && context.remainingTokens <= requiredTokens) floor(3, "context:insufficient-landing-reserve");

  if (currentGoal?.status === "active" && goalTokensLeft !== 0 && goalTokensLeft !== null && stage?.expectedGoalTokens !== undefined
    && stage.expectedGoalTokens > goalTokensLeft) floor(2, "goal:stage-exceeds-budget");
  else if (currentGoal?.status === "active" && goalTokensLeft !== null && goalTokensLeft > 0 && stage?.expectedGoalTokens
    && goalTokensLeft - stage.expectedGoalTokens <= reserveTokens)
    floor(2, "goal:stage-would-use-landing-reserve");
  else if (stage?.expectedGoalTokens !== undefined && !currentGoal) floor(1, "goal:unavailable-or-stale");
  return { state: states[level], reasons, canStartLargeStage: level === 0, canStartNewStage: level < 2,
    estimatedStageTokens: stageTokens, requiredContextTokens: requiredTokens,
    reserveTokens, stageBudget: stage, context, shortTerm: rates[0].window, longTerm: rates[1].window,
    ...(goal !== undefined || stage?.expectedGoalTokens !== undefined
      ? { goal: currentGoal ? { ...currentGoal, tokensLeft: goalTokensLeft } : null } : {}),
    coverage: {
      context: context ? "estimated" : "unavailable", session: usage.sessionTokens ? "measured" : "unavailable",
      shortTerm: rates[0].window ? "measured" : "unavailable", longTerm: rates[1].window ? "measured" : "unavailable",
      growth: growth ? "estimated" : "unavailable", stage: stage ? "estimated" : "unavailable",
    } };
}

export async function readLanding(source: UsageSource, stage?: StageBudget | null, policy?: LandingPolicy) {
  let usage: UsageObservation;
  try { usage = await source.read(); } catch { usage = emptyUsage(); }
  return { usage, assessment: assessLanding(usage, stage, policy) };
}
