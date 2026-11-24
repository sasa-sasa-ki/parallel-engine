import { open } from "node:fs/promises";
import { readUsage } from "./codex-usage.ts";
import {
  applyRateLimits, contextUsage, counter, emptyUsage, observationTime, record, type UsageSource,
} from "./usage-observation.ts";

const tailBytes = 1024 * 1024;

export async function rolloutThreadId(path: string) {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(65536);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const start = buffer.subarray(0, bytesRead);
    const end = start.indexOf(10);
    if (end < 0) return null;
    const row = record(JSON.parse(start.subarray(0, end).toString("utf8")));
    const id = record(row.payload).id;
    return row.type === "session_meta" && typeof id === "string"
      && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ? id : null;
  } finally {
    await file.close();
  }
}

export function rolloutSource(path: string): UsageSource {
  return { async read() {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const position = Math.max(0, size - tailBytes);
      const buffer = Buffer.alloc(size - position);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
      if (position) lines.shift();
      // A live writer may not have completed the last record yet.
      lines.pop();
      return observeRolloutLines(lines);
    } finally {
      await file.close();
    }
  } };
}

export function observeRolloutLines(lines: Iterable<string>) {
  const usage = emptyUsage("codex-rollout");
  let model: unknown;
  let beforeInvalidation: { usedTokens: number; limitTokens: number } | null = null;
  for (const line of lines) {
    let row: Record<string, unknown>;
    try { row = record(JSON.parse(line)); } catch { continue; }
    const payload = record(row.payload);
    const time = observationTime(row.timestamp);
    if (!time) continue;
    if (row.type === "compacted" || payload.type === "context_compacted"
      || (row.type === "turn_context" && model && payload.model && payload.model !== model)) {
      beforeInvalidation = usage.context ?? beforeInvalidation;
      usage.context = null;
      usage.contextGrowth = null;
    }
    if (row.type === "turn_context") model = payload.model ?? model;
    if (row.type !== "event_msg" || payload.type !== "token_count") continue;
    applyRateLimits(usage, payload.rate_limits, time);
    const info = record(payload.info);
    if (!Object.keys(info).length) continue;
    const total = readUsage(info.total_token_usage)?.total_tokens;
    const oldTotal = usage.sessionTokens;
    if (total !== undefined && (!oldTotal || total > oldTotal.value)) {
      if (oldTotal) {
        const intervalMs = Date.parse(time) - Date.parse(oldTotal.observedAt);
        if (intervalMs > 0) usage.recentRequestTokens = { value: total - oldTotal.value, intervalMs, observedAt: time };
      }
      usage.sessionTokens = { value: total, observedAt: time };
    }
    const last = record(info.last_token_usage);
    const prior = usage.context;
    const next = contextUsage(info.model_context_window, counter(last.total_tokens), time);
    // A rate-only refresh may replay the exact same context snapshot. Preserve its age.
    if (next && prior && next.limitTokens === prior.limitTokens && next.usedTokens === prior.usedTokens
      && total !== undefined && oldTotal?.value === total) continue;
    if (next && beforeInvalidation && next.limitTokens === beforeInvalidation.limitTokens
      && next.usedTokens === beforeInvalidation.usedTokens && oldTotal?.value === total) continue;
    beforeInvalidation = null;
    usage.context = next;
    if (prior && next && next.limitTokens === prior.limitTokens && next.usedTokens >= prior.usedTokens) {
      const intervalMs = Date.parse(time) - Date.parse(prior.observedAt);
      if (intervalMs > 0) usage.contextGrowth = {
        tokensPerMinute: Math.ceil((next.usedTokens - prior.usedTokens) * 60_000 / intervalMs),
        intervalMs, observedAt: time,
      };
    } else usage.contextGrowth = null;
  }
  return usage;
}
