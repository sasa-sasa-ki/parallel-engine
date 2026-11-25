const taskKinds = ["dialogue", "research", "canonical", "design", "implementation", "fix", "review", "handoff"] as const;
type Task = typeof taskKinds[number];
const costLimits = new Map<string, number>([
  ["semanticRoles", 8], ["cachedInputPct", 100], ["proposedRoundTrips", 32],
  ["projectedInferenceMs", 1_800_000], ["latencyBudgetMs", 1_800_000],
]);

type Signals = {
  task: Task;
  sources?: number;
  estimatedSourceTokens?: number;
  retainedRevision?: boolean;
  needChanges?: boolean;
  dependentReads?: boolean;
  requiresOriginal?: boolean;
  evidenceIncomplete?: boolean;
  canonicalApplies?: boolean;
  workspaceApplies?: boolean;
  localInferenceApproved?: boolean;
  semanticDelegation?: boolean;
  cpuSufficient?: boolean;
  semanticRoles?: number;
  cachedInputPct?: number;
  proposedRoundTrips?: number;
  projectedInferenceMs?: number;
  latencyBudgetMs?: number;
};

export function selectContext(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid context signals");
  const input = value as Signals;
  if (!taskKinds.includes(input.task)) throw new Error("unknown task type");
  const count = input.sources === undefined ? 0 : input.sources;
  const tokens = input.estimatedSourceTokens;
  if (!Number.isSafeInteger(count) || count < 0 || count > 100
    || (tokens !== undefined && (!Number.isSafeInteger(tokens) || tokens < 0))) throw new Error("invalid context measurements");
  for (const key of Object.keys(input)) {
    if (["task", "sources", "estimatedSourceTokens"].includes(key)) continue;
    const maximum = costLimits.get(key);
    if (maximum !== undefined) {
      const n = (input as unknown as Record<string, unknown>)[key];
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > maximum)
        throw new Error("invalid context cost signal");
      continue;
    }
    if (!["retainedRevision", "needChanges", "dependentReads", "requiresOriginal", "evidenceIncomplete",
      "canonicalApplies", "workspaceApplies", "localInferenceApproved", "semanticDelegation", "cpuSufficient"].includes(key)
      || typeof (input as Record<string, unknown>)[key] !== "boolean") throw new Error("invalid context signal");
  }
  const authority = input.task === "canonical" || input.canonicalApplies || input.workspaceApplies;
  const required = ["constraints", "evidence", "counterevidence", "uncertainty",
    ...(authority ? ["current-canonical-entry", "collaboration-charter"] : []),
    ...(input.workspaceApplies ? ["workspace-charter"] : [])];
  const estimatedUncachedTokens = tokens === undefined ? null : Math.ceil(tokens * (1 - (input.cachedInputPct ?? 0) / 100));
  const fitsLatency = input.latencyBudgetMs === undefined
    || (input.projectedInferenceMs !== undefined && input.projectedInferenceMs <= input.latencyBudgetMs);
  const semanticRoute = count === 1 && input.localInferenceApproved && input.semanticDelegation && input.cpuSufficient === false
    && (estimatedUncachedTokens ?? 0) >= 3000 && fitsLatency && (input.proposedRoundTrips ?? 1) <= 2;
  let strategy: string;
  if (input.requiresOriginal || input.evidenceIncomplete) strategy = "original-range";
  else if (input.dependentReads) strategy = "workflow-recipe";
  else if (input.retainedRevision && count === 1) strategy = input.needChanges ? "delta" : "revision";
  else if (count > 1) strategy = "batch";
  else if (semanticRoute) strategy = (input.semanticRoles ?? 1) >= 4 ? "local-dag" : "local-inference";
  else if (count || authority || input.task !== "dialogue") strategy = "local-projection";
  else strategy = "direct";
  return { strategy, required, advisory: true,
    ...(input.cachedInputPct === undefined ? {} : { estimatedUncachedTokens }),
    ...(strategy === "batch" ? { maxReadsPerCall: 4 } : {}) };
}
