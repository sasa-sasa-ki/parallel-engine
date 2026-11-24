import { counter, observationTime, record } from "./usage-observation.ts";

const modes = ["continue", "compact", "new-session"] as const;
type Mode = typeof modes[number];

export function estimateLifecycle(value: unknown) {
  const input = record(value);
  const planned = counter(input.plannedRequests);
  if (planned === null || planned < 1 || planned > 1000) throw new Error("plannedRequests must be 1..1000");
  const observed = record(input.options);
  const options = modes.map(mode => {
    const row = record(observed[mode]);
    const start = counter(row.averageInputTokens);
    const growth = row.growthPerRequest;
    const setup = counter(row.transitionTokens);
    const setupUncached = counter(row.transitionUncachedInput);
    const hit = row.cacheHitRate;
    if (start === null || typeof growth !== "number" || !Number.isFinite(growth) || setup === null)
      throw new Error("each option requires input, growth and transition observations");
    if (hit !== undefined && (typeof hit !== "number" || !Number.isFinite(hit) || hit < 0 || hit > 1))
      throw new Error("invalid cache hit rate");
    if ((row.transitionUncachedInput !== undefined && setupUncached === null)
      || (setupUncached !== null && setupUncached > setup)) throw new Error("invalid transition cache observation");
    if (mode === "continue" && (setup !== 0 || (setupUncached !== null && setupUncached !== 0)))
      throw new Error("continuing has no transition");
    let total = setup;
    let uncached = setupUncached ?? (setup === 0 ? 0 : null);
    const series = [];
    for (let request = 0; request < planned; request++) {
      const next = Math.max(0, start + request * growth);
      total += next;
      uncached = uncached === null || typeof hit !== "number" ? null : uncached + next * (1 - hit);
      if (total > Number.MAX_SAFE_INTEGER) throw new Error("lifecycle estimate exceeds safe precision");
      series.push({ inputPlusTransitionTokens: Math.round(total), uncachedInputTokens: uncached === null ? null : Math.round(uncached) });
    }
    return { mode, series };
  });
  const baseline = options[0].series;
  const firstLower = (row: typeof baseline, key: keyof typeof baseline[number]) => {
    const index = row.findIndex((item, i) => item[key] !== null && baseline[i][key] !== null && item[key]! < baseline[i][key]!);
    return index < 0 ? null : index + 1;
  };
  return { scope: "estimate-through-planned-horizon", plannedRequests: planned,
    options: options.map(({ mode, series }) => ({ mode, projected: series.at(-1),
      firstLowerTotalRequest: mode === "continue" ? null : firstLower(series, "inputPlusTransitionTokens"),
      firstLowerUncachedRequest: mode === "continue" ? null : firstLower(series, "uncachedInputTokens") })) };
}

export function goalObservation(value: unknown, threadId: string, observedAt: string) {
  const envelope = record(value);
  const data = record(envelope.method === "thread/goal/updated" ? envelope.params : envelope.result);
  const goal = record(data.goal);
  const observed = observationTime(observedAt);
  const tokensUsed = counter(goal.tokensUsed);
  const tokenBudget = counter(goal.tokenBudget);
  const status = goal.status;
  if (!observed || goal.threadId !== threadId || tokensUsed === null || typeof status !== "string"
    || !["active", "paused", "blocked", "usageLimited", "budgetLimited", "complete"].includes(status)) return null;
  return { source: "codex-app-server-goal" as const, observedAt: observed, status, tokenBudget, tokensUsed };
}
