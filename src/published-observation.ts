import { readUsage } from "./codex-usage.ts";
import { assessLanding } from "./safe-landing.ts";
import { contextUsage, counter, emptyUsage, observationTime, record, type RateWindow } from "./usage-observation.ts";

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
  const usage = {
    ...emptyUsage("codex-rollout"),
    shortTerm: rate(input.shortTerm, true),
    longTerm: rate(input.longTerm, false),
    context: contextAt ? contextUsage(context.limitTokens, context.usedTokens, contextAt) : null,
    recentRequestTokens: trend(input.recentRequestTokens),
    limitReportedAt: observationTime(input.limitReportedAt),
  };
  return {
    schema: "parallel-engine.published-observation/v1" as const, recordedAt, usage, checkpointedAt,
    session: sessionAt && cumulative && observed && requests !== null
      ? { observedAt: sessionAt, cumulative, observed, requests } : null,
    benchmark: benchmark(row.benchmark),
  };
}

export function observationForChat(value: unknown, now = Date.now()) {
  const snapshot = publishedObservation(value);
  if (!snapshot) return null;
  const current = assessLanding(snapshot.usage, null, undefined, now);
  return {
    source: "owner-published-codex" as const,
    recordedAt: snapshot.recordedAt,
    assessedAt: new Date(now).toISOString(),
    safeLanding: snapshot.checkpointedAt ? "CHECKPOINTED" : current.state,
    checkpointedAt: snapshot.checkpointedAt,
    canStartLargeStage: !snapshot.checkpointedAt && current.canStartLargeStage,
    context: current.context,
    shortTerm: current.shortTerm,
    longTerm: current.longTerm,
    lastObservedAt: {
      context: snapshot.usage.context?.observedAt ?? null,
      shortTerm: snapshot.usage.shortTerm?.observedAt ?? null,
      longTerm: snapshot.usage.longTerm?.observedAt ?? null,
    },
    recentRequestTokens: snapshot.usage.recentRequestTokens,
    session: snapshot.session,
    benchmark: snapshot.benchmark,
  };
}
