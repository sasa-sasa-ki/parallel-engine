import { readUsage } from "./codex-usage.ts";
import { assessLanding } from "./safe-landing.ts";
import { contextUsage, counter, emptyUsage, observationTime, record, type RateTrend, type RateWindow } from "./usage-observation.ts";

function rate(value: unknown, short: boolean): RateWindow | null {
  const row = record(value);
  const observedAt = observationTime(row.observedAt);
  const windowMinutes = counter(row.windowMinutes);
  const usedPct = row.usedPct;
  if (!observedAt || !windowMinutes || (windowMinutes <= 1440) !== short
    || typeof usedPct !== "number" || !Number.isFinite(usedPct) || usedPct < 0) return null;
  return { observedAt, windowMinutes, usedPct, remainingPct: Math.max(0, 100 - usedPct), resetsAt: observationTime(row.resetsAt) };
}

function trend(value: unknown) {
  const row = record(value);
  const observedAt = observationTime(row.observedAt);
  const tokens = counter(row.value);
  const intervalMs = counter(row.intervalMs);
  return observedAt && tokens !== null && intervalMs ? { observedAt, value: tokens, intervalMs } : null;
}

function rateTrends(value: unknown, shortTerm: RateWindow | null, longTerm: RateWindow | null) {
  const trends: NonNullable<ReturnType<typeof emptyUsage>["rateTrends"]> = {};
  for (const [key, window] of [["shortTerm", shortTerm], ["longTerm", longTerm]] as const) {
    const row = record(record(value)[key]);
    const observedAt = observationTime(row.observedAt), intervalMs = counter(row.intervalMs);
    if (window && observedAt && observedAt <= window.observedAt && intervalMs && intervalMs <= 300_000
      && typeof row.increasePct === "number" && row.increasePct > 0 && row.increasePct <= window.usedPct && row.increasePct <= 100) {
      const trend: RateTrend = { observedAt, intervalMs, increasePct: row.increasePct };
      trends[key] = trend;
    }
  }
  return trends;
}

function benchmark(value: unknown) {
  const row = record(value);
  const observedAt = observationTime(row.observedAt);
  const baseline = counter(row.baseline);
  const candidate = counter(row.candidate);
  const cases = counter(row.cases);
  const baselinePassed = counter(row.baselinePassed);
  const candidatePassed = counter(row.candidatePassed);
  const metric = row.metric;
  if (!observedAt || !baseline || candidate === null || !cases
    || baselinePassed === null || baselinePassed > cases || candidatePassed === null || candidatePassed > cases
    || (metric !== "codex-total-tokens" && metric !== "codex-uncached-input-tokens" && metric !== "payload-bytes")) return null;
  return { observedAt, metric, baseline, candidate, cases, baselinePassed, candidatePassed };
}

/** Allowlist numeric data at both publication and readback. */
export function publishedObservation(value: unknown) {
  const row = record(value);
  const recordedAt = observationTime(row.recordedAt);
  if (row.schema !== "parallel-engine.published-observation/v1" || !recordedAt) return null;
  const expiresAt = observationTime(row.expiresAt);
  const sessionRef = typeof row.sessionRef === "string" && /^[a-f0-9]{24}$/.test(row.sessionRef) ? row.sessionRef : null;
  if ((row.expiresAt !== undefined || row.sessionRef !== undefined)
    && (!expiresAt || !sessionRef || expiresAt <= recordedAt || Date.parse(expiresAt) - Date.parse(recordedAt) > 300_000)) return null;
  const input = record(row.usage);
  const context = record(input.context);
  const contextAt = observationTime(context.observedAt);
  const sessionInput = record(row.session);
  const sessionAt = observationTime(sessionInput.observedAt);
  const cumulative = readUsage(sessionInput.cumulative);
  const observed = readUsage(sessionInput.observed);
  const requests = counter(sessionInput.requests);
  const checkpointAt = observationTime(row.checkpointedAt);
  const checkpointedAt = checkpointAt && sessionAt && sessionAt <= checkpointAt && checkpointAt <= recordedAt
    ? checkpointAt : null;
  const shortTerm = rate(input.shortTerm, true), longTerm = rate(input.longTerm, false);
  const usage = {
    ...emptyUsage("codex-rollout"),
    shortTerm, longTerm,
    rateTrends: rateTrends(input.rateTrends, shortTerm, longTerm),
    context: contextAt ? contextUsage(context.limitTokens, context.usedTokens, contextAt) : null,
    recentRequestTokens: trend(input.recentRequestTokens),
    limitReportedAt: observationTime(input.limitReportedAt),
  };
  return {
    schema: "parallel-engine.published-observation/v1" as const, recordedAt, usage, checkpointedAt,
    ...(expiresAt ? { expiresAt, sessionRef } : {}),
    session: sessionAt && cumulative && observed && requests !== null
      ? { observedAt: sessionAt, cumulative, observed, requests } : null,
    benchmark: benchmark(row.benchmark),
  };
}

export function observationForChat(value: unknown, now = Date.now()) {
  const snapshot = publishedObservation(value);
  if (!snapshot) return null;
  const current = assessLanding(snapshot.usage, null, undefined, now);
  const expired = !!snapshot.expiresAt && (now >= Date.parse(snapshot.expiresAt) || now < Date.parse(snapshot.recordedAt));
  return {
    source: "owner-published-codex" as const,
    recordedAt: snapshot.recordedAt,
    ...(snapshot.expiresAt ? { expiresAt: snapshot.expiresAt, sessionRef: snapshot.sessionRef, expired } : {}),
    assessedAt: new Date(now).toISOString(),
    safeLanding: expired ? null : snapshot.checkpointedAt ? "CHECKPOINTED" : current.state,
    checkpointedAt: snapshot.checkpointedAt,
    canStartLargeStage: !expired && !snapshot.checkpointedAt && current.canStartLargeStage,
    context: expired ? null : current.context,
    shortTerm: expired ? null : current.shortTerm,
    longTerm: expired ? null : current.longTerm,
    lastObservedAt: {
      context: snapshot.usage.context?.observedAt ?? null,
      shortTerm: snapshot.usage.shortTerm?.observedAt ?? null,
      longTerm: snapshot.usage.longTerm?.observedAt ?? null,
    },
    recentRequestTokens: expired ? null : snapshot.usage.recentRequestTokens,
    session: expired ? null : snapshot.session,
    benchmark: expired ? null : snapshot.benchmark,
  };
}
