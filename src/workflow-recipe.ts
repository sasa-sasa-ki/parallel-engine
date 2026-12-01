import { assertContextRef, ContextEngine, contextMetrics } from "./context.ts";
import { evidenceId } from "./compress.ts";
import { ParallelEngine } from "./engine.ts";
import { LocalStore } from "./store.ts";
import type { StepSpec } from "./types.ts";
import { gitState } from "./landing-checkpoint.ts";
import { observationTime, record } from "./usage-observation.ts";

type Read = { ref: string; query?: string; knownRevision?: string };
type Recipe = "select-files" | "revision-delta" | "classify-log";
type RecipeAction = { id: string; dependsOn?: string[]; run: () => Promise<void> };

async function scheduleRecipe(name: string, actions: RecipeAction[]) {
  const byId = new Map(actions.map(action => [action.id, action]));
  const steps: StepSpec[] = actions.map(({ id, dependsOn }) => ({ id, dependsOn, kind: "extract", inputRef: id }));
  return new ParallelEngine({ resolveInput: async id => {
    await byId.get(id)!.run();
    return "completed";
  } }).run({ id: name, goal: "Read-only context recipe", steps });
}

function parseReads(input: string, recipe: Recipe): Read[] {
  if (Buffer.byteLength(input) > 4000) throw new Error("recipe input exceeds 4000 bytes");
  const rows: unknown = JSON.parse(input);
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 4) throw new Error("provide 1..4 recipe inputs");
  return rows.map(row => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("invalid recipe input");
    const keys = recipe === "revision-delta" ? ["ref", "query", "knownRevision"]
      : recipe === "select-files" ? ["ref", "query"] : ["ref"];
    if (Object.keys(row).some(key => !keys.includes(key))) throw new Error("unsupported recipe input field");
    assertContextRef(row.ref);
    if (row.ref.length > 300 || (row.query !== undefined && (typeof row.query !== "string" || row.query.length > 300)))
      throw new Error("invalid recipe input");
    if (recipe === "revision-delta" && (typeof row.knownRevision !== "string" || !/^[a-f0-9]{64}$/.test(row.knownRevision)))
      throw new Error("recipe requires a retained SHA-256 revision");
    return { ref: row.ref, query: row.query, knownRevision: row.knownRevision };
  });
}

/** The caller selects a fixed recipe. Only this module constructs its DAG and resolves its steps. */
export async function runRecipe(context: ContextEngine, store: LocalStore, name: string, input: string) {
  if (name !== "select-files" && name !== "revision-delta" && name !== "classify-log")
    throw new Error("unknown read-only recipe");
  const reads = parseReads(input, name);
  const actions: RecipeAction[] = [];
  const sources = new Map<string, string>();
  const loads = new Map<string, string>();
  const results = new Map<number, object>();
  const add = (id: string, action: () => Promise<void>, dependsOn?: string[]) => {
    actions.push({ id, dependsOn, run: action });
  };
  for (const [index, read] of reads.entries()) {
    let load = loads.get(read.ref);
    if (!load) {
      load = `read-${index}`;
      loads.set(read.ref, load);
      add(load, async () => { sources.set(read.ref, await context.read(read.ref)); });
    }
    add(`evaluate-${index}`, async () => {
      const source = sources.get(read.ref)!;
      if (name === "classify-log") {
        const id = evidenceId(source);
        await store.evidence(id, source);
        const lines = source.split(/\r?\n/);
        const categories = { error: 0, warning: 0 };
        for (const line of lines) {
          if (/\b(error|fatal|failed)\b/i.test(line)) categories.error++;
          else if (/\bwarn(?:ing)?\b/i.test(line)) categories.warning++;
        }
        const { excerpt, lossy } = contextMetrics(source, 800);
        results.set(index, { ref: read.ref, evidenceRef: id, categories, excerpt, sourceLines: lines.length, incomplete: lossy });
        return;
      }
      if (read.knownRevision) {
        const delta = await context.deltaText(read.ref, read.knownRevision, 800, source);
        if (delta.baseAvailable !== false) {
          results.set(index, delta);
          return;
        }
      }
      const { ref, revision, excerpt, evidenceRef, matchedLines, omittedLines, incomplete } =
        await context.projectText({ ref: read.ref, query: read.query, maxChars: 800 }, source);
      results.set(index, { ref, revision, excerpt, evidenceRef, matchedLines, omittedLines, incomplete,
        ...(read.knownRevision ? { unchanged: false, baseAvailable: false } : {}) });
    }, [load]);
  }
  const receipt = await scheduleRecipe(name, actions);
  const items = reads.map((read, index) => results.get(index) ?? { ref: read.ref, error: "read-unavailable" });
  const unverified = items.flatMap(item => {
    const ref = "ref" in item ? item.ref : null;
    if ("error" in item) return [{ ref, reason: "read-unavailable" }];
    return [
      ...("incomplete" in item && item.incomplete ? [{ ref, reason: "excerpt-only" }] : []),
      ...("baseAvailable" in item && item.baseAvailable === false ? [{ ref, reason: "base-unavailable" }] : []),
    ];
  });
  const evidenceIds = [...new Set(items.flatMap(item =>
    ["evidenceRef", "baseEvidenceRef"].flatMap(key => {
      const id = (item as Record<string, unknown>)[key];
      return typeof id === "string" ? [id] : [];
    })
  ))];
  return { recipe: name, status: results.size === reads.length ? "completed" : results.size ? "partial" : "failed",
    authority: "local-only", items, evidenceIds, unverified,
    nextSafeAction: unverified.length ? "Use evidence for missing conditions, reconcile unavailable bases or retry unavailable reads." : null,
    durationMs: receipt.durationMs };
}

/** Compare local Git with a previously captured state packet. Preserve the packet's observed time and its limitations. */
export async function reconcileCheckout(root: string, context: ContextEngine, store: LocalStore, ref: string) {
  assertContextRef(ref);
  let local: Awaited<ReturnType<typeof gitState>> | undefined;
  let captured: { observedAt: string; currentHead: string | null; prState: string | null;
    prHead: string | null; ciHead: string | null; ciOk: boolean | null; evidenceRef: string } | undefined;
  let comparison: { current: string; pr: string; ci: string } | null = null;
  const hash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value) ? value : null;
  const compare = (head: string | null, actual: string) => !head ? "unavailable" : head === actual ? "match" : "mismatch";
  const receipt = await scheduleRecipe("reconcile-checkout", [
    { id: "git", run: async () => { local = await gitState(root); } },
    { id: "capture", run: async () => {
      const source = await context.read(ref);
      const value = record(JSON.parse(source));
      const observedAt = observationTime(value.observedAt);
      if (value.schema !== "parallel-engine.checkout-capture/v1" || !observedAt || Date.parse(observedAt) > Date.now())
        throw new Error("invalid captured state");
      const pull = record(value.pullRequest);
      const prState = typeof pull.state === "string" && ["OPEN", "MERGED", "CLOSED"].includes(pull.state) ? pull.state : null;
      const ci = record(value.ci);
      const id = evidenceId(source);
      await store.evidence(id, source);
      captured = { observedAt, currentHead: hash(value.currentHead), prState,
        prHead: prState === "MERGED" ? hash(pull.mergeCommit) : hash(pull.head),
        ciHead: hash(ci.sha), ciOk: typeof ci.ok === "boolean" && ci.dryRun === false ? ci.ok : null, evidenceRef: id };
    } },
    { id: "compare", dependsOn: ["git", "capture"], run: async () => {
      comparison = { current: compare(captured!.currentHead, local!.head), pr: compare(captured!.prHead, local!.head),
        ci: compare(captured!.ciHead, local!.head) };
    } },
  ]);
  const unverified = ["remote-freshness", ...(!local ? ["local-git"] : []), ...(!captured ? ["state-capture"] : [])];
  return { recipe: "reconcile-checkout", status: receipt.status, authority: "local-and-captured",
    local: local ? { branch: local.branch, head: local.head, dirty: local.dirty } : null,
    captured: captured ?? null, comparison, evidenceIds: captured ? [captured.evidenceRef] : [], unverified,
    nextSafeAction: "Verify the current canonical revision, PR and CI through their owning read paths before proceeding.",
    durationMs: receipt.durationMs };
}
