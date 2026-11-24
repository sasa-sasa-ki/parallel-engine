import { emptyUsage, type UsageObservation, type UsageSource } from "./usage-observation.ts";

const states = ["NORMAL", "CAUTION", "PREPARE", "LANDING"] as const;
export type LandingState = (typeof states)[number] | "CHECKPOINTED";
export type LandingPolicy = {
  cautionPct: number;
  preparePct: number;
  landingPct: number;
  reserveTokens: number;
  maxContextAgeMs: number;
  maxRateAgeMs: number;
};
export const defaultLandingPolicy: Readonly<LandingPolicy> = {
  cautionPct: 70, preparePct: 85, landingPct: 90, reserveTokens: 4_000,
  maxContextAgeMs: 15 * 60_000, maxRateAgeMs: 5 * 60_000,
};
export type StageBudget = {
  additionalContextTokens: number;
  toolCalls: number;
  contextTokensPerTool: number;
  durationMinutes: number;
  expectedGoalTokens?: number;
};

export function assessLanding(usage: UsageObservation, stage: StageBudget | null = null,
  policy: LandingPolicy = defaultLandingPolicy, now = Date.now(),
  goal?: { observedAt: string; status: string; tokenBudget: number | null; tokensUsed: number } | null) {
  const { cautionPct, preparePct, landingPct, reserveTokens, maxContextAgeMs, maxRateAgeMs } = policy;
  if (!(0 < cautionPct && cautionPct < preparePct && preparePct < landingPct && landingPct <= 100)
    || ![reserveTokens, maxContextAgeMs, maxRateAgeMs].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("invalid landing policy");
  }
  if (stage && (![stage.additionalContextTokens, stage.toolCalls, stage.contextTokensPerTool, stage.durationMinutes]
    .every(n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER)
    || !Number.isSafeInteger(stage.toolCalls)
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
    return { key, window: valid ? window : null };
  });
  const checkPct = (source: string, usedPct: number) => {
    if (usedPct >= landingPct) floor(3, `${source}:landing-threshold`);
    else if (usedPct >= preparePct) floor(2, `${source}:prepare-threshold`);
    else if (usedPct >= cautionPct) floor(1, `${source}:caution-threshold`);
  };
  if (context) checkPct("context", context.usedPct);
  else floor(1, "context:unavailable-or-stale");
  for (const { key, window } of rates) {
    if (window) checkPct(key, window.usedPct);
    else floor(1, `${key}:unavailable-or-stale`);
  }
  if (usage.limitReportedAt && fresh(usage.limitReportedAt, maxRateAgeMs)) floor(3, "service:limit-reported");

  const growth = context && usage.contextGrowth && fresh(usage.contextGrowth.observedAt, maxContextAgeMs)
    && usage.contextGrowth.intervalMs >= 5_000 ? usage.contextGrowth : null;
  const stageTokens = stage ? Math.ceil(Math.max(
    stage.additionalContextTokens + stage.toolCalls * stage.contextTokensPerTool,
    (growth?.tokensPerMinute ?? 0) * stage.durationMinutes,
  )) : null;
  const requiredTokens = reserveTokens + (stageTokens ?? 0);
  if (!Number.isSafeInteger(requiredTokens)) throw new Error("stage budget exceeds safe integer precision");
  if (context && context.remainingTokens <= requiredTokens) floor(3, "context:insufficient-landing-reserve");
  if (!context && stageTokens !== null && stageTokens >= reserveTokens) floor(2, "context:large-stage-without-observation");
  const currentGoal = goal && fresh(goal.observedAt, maxContextAgeMs) ? goal : null;
  const goalTokensLeft = currentGoal?.tokenBudget == null ? null : Math.max(0, currentGoal.tokenBudget - currentGoal.tokensUsed);
  if (currentGoal?.status === "budgetLimited" || (currentGoal?.status === "active" && goalTokensLeft === 0))
    floor(3, "goal:budget-exhausted");
  else if (currentGoal?.status === "active" && goalTokensLeft !== null && stage?.expectedGoalTokens !== undefined
    && stage.expectedGoalTokens > goalTokensLeft) floor(2, "goal:stage-exceeds-budget");
  else if (stage?.expectedGoalTokens !== undefined && !currentGoal) floor(1, "goal:unavailable-or-stale");
  return { state: states[level], reasons, canStartLargeStage: level === 0,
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
