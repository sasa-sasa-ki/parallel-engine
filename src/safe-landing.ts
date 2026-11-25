import { emptyUsage, type UsageObservation, type UsageSource } from "./usage-observation.ts";

export const landingReserves = { emergency: 4_000, light: 12_000, standard: 16_000, full: 40_000 } as const;
export type LandingMode = keyof typeof landingReserves;
const legacyScopes = { checkpoint: "emergency", reconcile: "light", release: "standard" } as const;
export type LandingScope = keyof typeof legacyScopes;

const states = ["NORMAL", "CAUTION", "PREPARE", "LANDING"] as const;
export type LandingState = (typeof states)[number] | "CHECKPOINTED";
export type LandingPolicy = {
  cautionPct: number;
  preparePct: number;
  landingPct: number;
  reserveTokens?: number;
  reserveOverrides?: Partial<Record<LandingMode, number>>;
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
  landingMode?: LandingMode;
};

export function calibrateLandingReserves(samples: readonly { mode: LandingMode; peakContextIncrease: number }[]) {
  const reserves = { ...landingReserves } as Record<LandingMode, number>;
  for (const { mode, peakContextIncrease } of samples) {
    if (!Object.hasOwn(reserves, mode) || !Number.isSafeInteger(peakContextIncrease) || peakContextIncrease < 0)
      throw new Error("invalid landing measurement");
    const withMargin = Math.ceil(peakContextIncrease / 800) * 1000;
    if (!Number.isSafeInteger(withMargin)) throw new Error("landing measurement exceeds safe precision");
    reserves[mode] = Math.max(reserves[mode], withMargin);
  }
  reserves.light = Math.max(reserves.light, reserves.emergency);
  reserves.standard = Math.max(reserves.standard, reserves.light);
  reserves.full = Math.max(reserves.full, reserves.standard);
  return reserves;
}

export function assessLanding(usage: UsageObservation, stage: StageBudget | null = null,
  policy: LandingPolicy = defaultLandingPolicy, now = Date.now(),
  goal?: { observedAt: string; status: string; tokenBudget: number | null; tokensUsed: number } | null) {
  const { cautionPct, preparePct, landingPct, reserveTokens: fixedReserve, reserveOverrides, maxContextAgeMs, maxRateAgeMs } = policy;
  const reserves = { ...landingReserves, ...reserveOverrides };
  if (!(0 < cautionPct && cautionPct < preparePct && preparePct < landingPct && landingPct <= 100)
    || ![fixedReserve ?? reserves.emergency, maxContextAgeMs, maxRateAgeMs].every(n => Number.isSafeInteger(n) && n > 0)
    || Object.keys(reserves).some(mode => !Object.hasOwn(landingReserves, mode))
    || !Object.values(reserves).every((n, i, values) => Number.isSafeInteger(n) && n > 0 && (i === 0 || n >= values[i - 1]))) {
    throw new Error("invalid landing policy");
  }
  if (stage && (![stage.additionalContextTokens, stage.toolCalls, stage.contextTokensPerTool, stage.durationMinutes]
    .every(n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER)
    || !Number.isSafeInteger(stage.toolCalls)
    || (stage.landingScope !== undefined && !Object.hasOwn(legacyScopes, stage.landingScope))
    || (stage.landingMode !== undefined && !Object.hasOwn(landingReserves, stage.landingMode))
    || (stage.landingMode !== undefined && stage.landingScope !== undefined)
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

  const largeStage = stageTokens !== null && stageTokens >= (fixedReserve ?? reserves.emergency);
  if (largeStage) {
    if (!context) floor(2, "context:large-stage-without-observation");
    if (rates.some(rate => !rate.window)) floor(2, "rate:large-stage-without-observation");
  }
  if (context && growth && fresh(growth.observedAt, 120_000) && growth.intervalMs <= 120_000
    && growth.tokensPerMinute * growth.intervalMs / 60_000 >= context.limitTokens * 0.15
    && context.remainingTokens <= (fixedReserve ?? reserves.standard) + growth.tokensPerMinute)
    floor(3, "context:rapid-decline");

  const requestedMode = stage?.landingMode ?? (stage?.landingScope ? legacyScopes[stage.landingScope] : undefined);
  const plannedMode = requestedMode ?? (level >= 2 || largeStage ? "standard" : "light");
  const plannedReserveTokens = fixedReserve ?? reserves[plannedMode];
  const requiredTokens = plannedReserveTokens + (stageTokens ?? 0);
  if (!Number.isSafeInteger(requiredTokens)) throw new Error("stage budget exceeds safe integer precision");
  if (context && context.remainingTokens <= requiredTokens) floor(3, "context:insufficient-landing-reserve");

  if (currentGoal?.status === "active" && goalTokensLeft !== 0 && goalTokensLeft !== null && stage?.expectedGoalTokens !== undefined
    && stage.expectedGoalTokens > goalTokensLeft) floor(2, "goal:stage-exceeds-budget");
  else if (currentGoal?.status === "active" && goalTokensLeft !== null && goalTokensLeft > 0 && stage?.expectedGoalTokens
    && goalTokensLeft - stage.expectedGoalTokens <= plannedReserveTokens)
    floor(2, "goal:stage-would-use-landing-reserve");
  else if (stage?.expectedGoalTokens !== undefined && !currentGoal) floor(1, "goal:unavailable-or-stale");
  const emergency = requestedMode === "emergency" && stage?.landingMode === "emergency"
    || reasons.some(reason => /:(?:rapid-decline|limit-reported|budget-exhausted)$/.test(reason))
    || !!context && context.remainingTokens < plannedReserveTokens;
  if (emergency && level < 3) floor(3, "landing:emergency-save");
  const landingMode = emergency ? "emergency" : plannedMode;
  const reserveTokens = fixedReserve ?? reserves[landingMode];
  return { state: states[level], reasons, canStartLargeStage: level === 0, canStartNewStage: level < 2,
    estimatedStageTokens: stageTokens, requiredContextTokens: requiredTokens,
    landingMode, reserveTokens, plannedReserveTokens, checkpointOnly: landingMode === "emergency" && level === 3,
    stageBudget: stage, context, shortTerm: rates[0].window, longTerm: rates[1].window,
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
