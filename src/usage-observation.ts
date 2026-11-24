export type Coverage = "measured" | "estimated" | "partial" | "unavailable";

export type RateWindow = {
  usedPct: number;
  remainingPct: number;
  windowMinutes: number;
  resetsAt: string | null;
  observedAt: string;
};

export type ContextUsage = {
  limitTokens: number;
  usedTokens: number;
  remainingTokens: number;
  usedPct: number;
  observedAt: string;
};
export type RateTrend = { increasePct: number; intervalMs: number; observedAt: string };

export type UsageObservation = {
  source: "codex-rollout" | "codex-app-server" | "unavailable";
  context: ContextUsage | null;
  sessionTokens: { value: number; observedAt: string } | null;
  shortTerm: RateWindow | null;
  longTerm: RateWindow | null;
  rateTrends?: Partial<Record<"shortTerm" | "longTerm", RateTrend>>;
  contextGrowth: { tokensPerMinute: number; intervalMs: number; observedAt: string } | null;
  recentRequestTokens: { value: number; intervalMs: number; observedAt: string } | null;
  limitReportedAt: string | null;
};

export interface UsageSource {
  read(): Promise<UsageObservation>;
}

/** Account activity is a separate series. The service does not label activity by client. */
export function observeAccountActivity(value: unknown, observedAt: string) {
  const time = observationTime(observedAt);
  const data = record(record(value).result);
  if (!time || !("summary" in data || "dailyUsageBuckets" in data)) return null;
  const summary = record(data.summary);
  const buckets = new Map<string, number>();
  let invalidBuckets = false;
  if (Array.isArray(data.dailyUsageBuckets)) {
    for (const bucket of data.dailyUsageBuckets) {
      const { startDate, tokens: value } = record(bucket);
      const tokens = counter(value);
      if (typeof startDate !== "string" || !/^\d{4}-\d\d-\d\d$/.test(startDate)
        || observationTime(startDate)?.slice(0, 10) !== startDate || tokens === null || buckets.has(startDate)) {
        invalidBuckets = true;
        break;
      }
      buckets.set(startDate, tokens);
    }
  }
  return {
    source: "codex-app-server-account-activity" as const, observedAt: time, ordinaryChatCoverage: "unknown" as const,
    summary: {
      lifetimeTokens: counter(summary.lifetimeTokens), peakDailyTokens: counter(summary.peakDailyTokens),
      longestRunningTurnSec: counter(summary.longestRunningTurnSec),
      currentStreakDays: counter(summary.currentStreakDays), longestStreakDays: counter(summary.longestStreakDays),
    },
    dailyUsageBuckets: Array.isArray(data.dailyUsageBuckets) && !invalidBuckets
      ? Array.from(buckets, ([startDate, tokens]) => ({ startDate, tokens })) : null,
  };
}

export function emptyUsage(source: UsageObservation["source"] = "unavailable"): UsageObservation {
  return { source, context: null, sessionTokens: null, shortTerm: null, longTerm: null,
    contextGrowth: null, recentRequestTokens: null, limitReportedAt: null };
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function counter(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function observationTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function contextUsage(window: unknown, used: unknown, observedAt: string): ContextUsage | null {
  const limitTokens = counter(window);
  const usedTokens = counter(used);
  if (!limitTokens || usedTokens === null) return null;
  return { limitTokens, usedTokens, remainingTokens: Math.max(0, limitTokens - usedTokens),
    usedPct: 100 * usedTokens / limitTokens, observedAt };
}

function rateWindow(value: unknown, observedAt: string): RateWindow | null {
  const row = record(value);
  const usedPct = row.usedPercent ?? row.used_percent;
  const windowMinutes = counter(row.windowDurationMins ?? row.window_minutes);
  const epoch = counter(row.resetsAt ?? row.resets_at);
  if (typeof usedPct !== "number" || !Number.isFinite(usedPct) || usedPct < 0 || !windowMinutes) return null;
  const resetsAt = epoch && epoch <= 8_640_000_000_000 ? new Date(epoch * 1000).toISOString() : null;
  return { usedPct, remainingPct: Math.max(0, 100 - usedPct), windowMinutes, resetsAt, observedAt };
}

export function applyRateLimits(usage: UsageObservation, value: unknown, observedAt: string) {
  const row = record(value);
  const id = row.limitId ?? row.limit_id;
  // Product-specific pools must never be mistaken for the account's Codex pool.
  if (id != null && id !== "codex") return;
  for (const window of [rateWindow(row.primary, observedAt), rateWindow(row.secondary, observedAt)]) {
    if (!window) continue;
    // Name by the reported duration, not by position (a weekly-only plan can use primary).
    const key = window.windowMinutes <= 24 * 60 ? "shortTerm" : "longTerm";
    const previous = usage[key];
    const intervalMs = Date.parse(window.observedAt) - Date.parse(previous?.observedAt ?? "");
    if (previous && intervalMs <= 0) continue;
    const trends = usage.rateTrends ??= {};
    if (previous?.resetsAt && previous.resetsAt === window.resetsAt && previous.windowMinutes === window.windowMinutes
      && Date.parse(previous.observedAt) < Date.parse(previous.resetsAt) && Date.parse(observedAt) < Date.parse(previous.resetsAt)
      && intervalMs <= 300_000 && window.usedPct > previous.usedPct) {
      const priorTrend = trends[key];
      const priorStart = priorTrend ? Date.parse(priorTrend.observedAt) - priorTrend.intervalMs : null;
      const fullInterval = priorStart === null ? intervalMs : Date.parse(observedAt) - priorStart;
      const keepPrior = priorTrend && fullInterval <= 300_000;
      trends[key] = { increasePct: window.usedPct - previous.usedPct + (keepPrior ? priorTrend.increasePct : 0),
        intervalMs: keepPrior ? fullInterval : intervalMs, observedAt };
    } else if (previous?.usedPct !== window.usedPct || previous?.resetsAt !== window.resetsAt) delete trends[key];
    usage[key] = window;
  }
  const reason = row.rateLimitReachedType ?? row.rate_limit_reached_type;
  if (typeof reason === "string" && reason.length) usage.limitReportedAt = observedAt;
  else if (usage.shortTerm?.observedAt === observedAt || usage.longTerm?.observedAt === observedAt) usage.limitReportedAt = null;
}

/** Accept an already authorized App Server reply/notification. Never fetch credentials. */
export function observeAppServer(value: unknown, observedAt: string): UsageObservation {
  const usage = emptyUsage("codex-app-server");
  const time = observationTime(observedAt);
  if (!time) return usage;
  const row = record(value);
  const data = record(row.result ?? row.params);
  const byId = record(data.rateLimitsByLimitId);
  const limits = byId.codex ?? data.rateLimits;
  applyRateLimits(usage, limits, time);
  if (row.method === "thread/tokenUsage/updated") {
    const tokens = record(data.tokenUsage);
    usage.context = contextUsage(tokens.modelContextWindow, record(tokens.last).totalTokens, time);
    const total = counter(record(tokens.total).totalTokens);
    if (total !== null) usage.sessionTokens = { value: total, observedAt: time };
  }
  return usage;
}
