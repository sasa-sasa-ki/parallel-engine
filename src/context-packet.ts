import { createHash } from "node:crypto";
import { measureText } from "./token-profiler.ts";

export type ContextFragment = {
  ref: string;
  revision: string;
  evidenceRef: string;
  text: string;
  stable: boolean;
};

/** Preserve the caller's order within each segment and deduplicate only identical evidence. */
export function contextPacket(fragments: ContextFragment[]) {
  const stable: ContextFragment[] = [], changing: ContextFragment[] = [];
  const seen = new Set<string>();
  for (const fragment of fragments) {
    if (!fragment.ref || !fragment.revision || !fragment.evidenceRef || typeof fragment.text !== "string") {
      throw new Error("context fragment requires source, revision and evidence");
    }
    const fingerprint = JSON.stringify([fragment.ref, fragment.revision, fragment.evidenceRef, fragment.text]);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    (fragment.stable ? stable : changing).push(fragment);
  }
  const serialize = (rows: ContextFragment[]) => rows.map(({ ref, revision, evidenceRef, text }) =>
    JSON.stringify({ ref, revision, evidenceRef, text })).join("\n");
  const prefix = serialize(stable);
  const suffix = serialize(changing);
  const body = [prefix, suffix].filter(Boolean).join("\n");
  return { body, stableFingerprint: createHash("sha256").update(prefix).digest("hex"),
    stableMetrics: measureText(prefix), totalMetrics: measureText(body), duplicates: fragments.length - seen.size };
}

export type CacheMetrics = { input: number; cachedInput: number; output: number; requests: number; durationMs: number };
export function compareCache(before: CacheMetrics, after: CacheMetrics) {
  const metrics = ({ input, cachedInput, output, requests, durationMs }: CacheMetrics) => {
    if (![input, cachedInput, output, requests, durationMs].every(value => Number.isFinite(value) && value >= 0)
      || cachedInput > input) throw new Error("invalid observed cache metrics");
    return { total: input + output, uncachedInput: input - cachedInput, cachedInput,
      hitPct: input ? 100 * cachedInput / input : null, requests, durationMs };
  };
  return { before: metrics(before), after: metrics(after) };
}
