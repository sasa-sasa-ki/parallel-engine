import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ContextEngine } from "../src/context.ts";
import { LocalStore } from "../src/store.ts";
import { selectContext } from "../src/adaptive-context.ts";
import { estimateLifecycle, goalObservation } from "../src/context-lifecycle.ts";
import { assessLanding } from "../src/safe-landing.ts";
import { emptyUsage } from "../src/usage-observation.ts";
import { observationForChat } from "../src/published-observation.ts";
import { rolloutThreadId } from "../src/rollout-observation.ts";
import { runRecipe } from "../src/workflow-recipe.ts";

const cli = fileURLToPath(new URL("../src/context-cli.ts", import.meta.url));
test("workflow uses retained revision, delta or local projection, and preserves independent success", async () => {
  const root = await mkdtemp(join(tmpdir(), "recipe-test-"));
  const store = new LocalStore(join(root, ".parallel-state", "context"));
  const context = new ContextEngine(root, store);
  const call = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" }));
  try {
    await writeFile(join(root, "operations.md"), "approved by owner\ncurrent=ready\n");
    const base = await context.project({ ref: "operations.md" });
    const run = (knownRevision: string) => call("recipe", "revision-delta", JSON.stringify([
      { ref: "operations.md", knownRevision, query: "owner" }, { ref: "missing.md", knownRevision },
    ]));
    const stable = run(base.revision);
    assert.equal(stable.status, "partial");
    assert.equal(stable.items[0].unchanged, true);
    assert.equal(stable.items[1].error, "read-unavailable");
    await writeFile(join(root, "operations.md"), "approved by owner\ncurrent=blocked\n");
    const changed = run(base.revision);
    assert.equal(changed.items[0].baseAvailable, true);
    assert.equal(changed.items[0].excerpt, "current=blocked");
    assert.equal(changed.evidenceIds.length, 2);
    assert.match(call("evidence", changed.items[0].evidenceRef).text, /approved by owner/);
    const missing = run("a".repeat(64));
    assert.equal(missing.items[0].baseAvailable, false);
    assert.ok(missing.unverified.some((item: { reason: string }) => item.reason === "base-unavailable"));
    const forbidden = spawnSync(process.execPath, [cli, "recipe", "select-files", '[{"ref":"operations.md","command":"node"}]'],
      { cwd: root, encoding: "utf8" });
    assert.equal(forbidden.status, 1);
    assert.match(forbidden.stderr, /unsupported recipe input field/);
    await writeFile(join(root, "unit.log"), "WARN transient\nWARN transient\nERROR stop");
    const diagnostic = call("recipe", "classify-log", JSON.stringify([{ ref: "unit.log" }]));
    assert.deepEqual(diagnostic.items[0].categories, { error: 1, warning: 2 });
    assert.match(diagnostic.items[0].excerpt, /×2/);
    assert.match(call("evidence", diagnostic.items[0].evidenceRef).text, /ERROR stop/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workflow shares one read across independent revision evaluations", async () => {
  const root = await mkdtemp(join(tmpdir(), "recipe-shared-read-"));
  const store = new LocalStore(join(root, ".parallel-state", "context"));
  const context = new ContextEngine(root, store);
  try {
    await writeFile(join(root, "shared.md"), "alpha first\nstate=old\n");
    const old = await context.project({ ref: "shared.md" });
    await writeFile(join(root, "shared.md"), "alpha first\nbeta second\n");
    const current = await context.project({ ref: "shared.md" });
    const reads = new Map<string, number>();
    const read = context.read.bind(context);
    context.read = async ref => {
      reads.set(ref, (reads.get(ref) ?? 0) + 1);
      return read(ref);
    };
    const result = await runRecipe(context, store, "revision-delta", JSON.stringify([
      { ref: "shared.md", knownRevision: current.revision, query: "alpha" },
      { ref: "shared.md", knownRevision: current.revision, query: "beta" },
      { ref: "shared.md", knownRevision: old.revision, query: "beta" },
    ]));
    assert.equal(reads.get("shared.md"), 1);
    assert.equal(result.status, "completed");
    assert.equal(result.items[0].unchanged, true);
    assert.equal(result.items[1].unchanged, true);
    assert.equal(result.items[2].unchanged, false);
    assert.equal(result.items[2].baseAvailable, true);
    assert.equal(result.items[2].excerpt, "beta second");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workflow retries shared reads per recipe while preserving independent success", async () => {
  const root = await mkdtemp(join(tmpdir(), "recipe-shared-read-"));
  const store = new LocalStore(join(root, ".parallel-state", "context"));
  const context = new ContextEngine(root, store);
  const reads = new Map<string, number>();
  const read = context.read.bind(context);
  context.read = async ref => {
    reads.set(ref, (reads.get(ref) ?? 0) + 1);
    return read(ref);
  };
  try {
    await writeFile(join(root, "shared.md"), "alpha first\nbeta second\n");
    const result = await runRecipe(context, store, "select-files", JSON.stringify([
      { ref: "shared.md", query: "alpha" },
      { ref: "missing.md", query: "missing" },
      { ref: "shared.md", query: "beta" },
      { ref: "missing.md", query: "still missing" },
    ]));
    assert.equal(reads.get("shared.md"), 1);
    assert.equal(reads.get("missing.md"), 1);
    assert.equal(result.status, "partial");
    assert.match(result.items[0].excerpt, /alpha first/);
    assert.deepEqual(result.items[1], { ref: "missing.md", error: "read-unavailable" });
    assert.match(result.items[2].excerpt, /beta second/);
    assert.deepEqual(result.items[3], { ref: "missing.md", error: "read-unavailable" });
    assert.equal(result.items[0].evidenceRef, result.items[2].evidenceRef);
    const retried = await runRecipe(context, store, "select-files", JSON.stringify([
      { ref: "missing.md" },
      { ref: "shared.md", query: "alpha" },
    ]));
    assert.equal(reads.get("shared.md"), 2);
    assert.equal(reads.get("missing.md"), 2);
    assert.equal(retried.status, "partial");
    assert.deepEqual(retried.items[0], { ref: "missing.md", error: "read-unavailable" });
    assert.match(retried.items[1].excerpt, /alpha first/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("adaptive decision prioritizes missing evidence and preserves applicable authority", () => {
  assert.equal(selectContext({ task: "dialogue" }).strategy, "direct");
  assert.equal(selectContext({ task: "review", sources: 1, retainedRevision: true }).strategy, "revision");
  assert.equal(selectContext({ task: "fix", sources: 1, retainedRevision: true, needChanges: true }).strategy, "delta");
  assert.equal(selectContext({ task: "research", sources: 2 }).strategy, "batch");
  assert.equal(selectContext({ task: "implementation", dependentReads: true }).strategy, "workflow-recipe");
  const authority = selectContext({ task: "handoff", workspaceApplies: true, evidenceIncomplete: true, dependentReads: true });
  assert.equal(authority.strategy, "original-range");
  assert.ok(authority.required.includes("collaboration-charter"));
  assert.ok(authority.required.includes("workspace-charter"));
  assert.ok(authority.required.includes("counterevidence"));
  assert.equal(selectContext({ task: "review", sources: 1, estimatedSourceTokens: 9000, semanticDelegation: true }).strategy, "local-projection");
  const candidate = { task: "review", sources: 1, estimatedSourceTokens: 9000, semanticDelegation: true, localInferenceApproved: true };
  assert.equal(selectContext(candidate).strategy, "local-inference");
  assert.equal(selectContext({ ...candidate, semanticRoles: 4 }).strategy, "local-dag");
  for (const limit of [{ cpuSufficient: true }, { cachedInputPct: 90 }, { latencyBudgetMs: 1000, projectedInferenceMs: 1500 },
    { proposedRoundTrips: 3 }]) assert.equal(selectContext({ ...candidate, ...limit }).strategy, "local-projection");
  assert.throws(() => selectContext({ task: "dialogue", sources: null }));
});

test("checkout recipe compares captured current, merged PR and one-shot CI against actual Git", async () => {
  const root = await mkdtemp(join(tmpdir(), "recipe-checkout-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "Synthetic");
    const head = git("rev-parse", "HEAD");
    await writeFile(join(root, "capture.json"), JSON.stringify({
      schema: "parallel-engine.checkout-capture/v1", observedAt: new Date().toISOString(),
      currentHead: head, pullRequest: { state: "MERGED", head: "b".repeat(40), mergeCommit: head },
      ci: { sha: "a".repeat(40), ok: true, dryRun: false },
    }));
    const result = JSON.parse(execFileSync(process.execPath, [cli, "recipe", "reconcile-checkout", "capture.json"],
      { cwd: root, encoding: "utf8" }));
    assert.equal(result.status, "completed");
    assert.deepEqual(result.comparison, { current: "match", pr: "match", ci: "mismatch" });
    assert.equal(result.local.dirty, true);
    assert.deepEqual(result.unverified, ["remote-freshness"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("transition estimates include setup and can favor a different mode for uncached input", () => {
  const result = estimateLifecycle({ plannedRequests: 5, options: {
    continue: { averageInputTokens: 100, growthPerRequest: 10, transitionTokens: 0, cacheHitRate: 0.8 },
    compact: { averageInputTokens: 60, growthPerRequest: 10, transitionTokens: 110, transitionUncachedInput: 20, cacheHitRate: 0.3 },
    "new-session": { averageInputTokens: 50, growthPerRequest: 10, transitionTokens: 1 },
  } });
  assert.equal(result.options[1].firstLowerTotalRequest, 3);
  assert.equal(result.options[1].firstLowerUncachedRequest, null);
  assert.equal(result.options[2].projected?.uncachedInputTokens, null);
});

test("goal budget is scoped to its thread and fresh assessment; expired publication is redacted", async () => {
  const time = "2026-11-25T05:00:00Z";
  const now = Date.parse(time);
  const goal = { threadId: "fixture", tokenBudget: 55, tokensUsed: 50, status: "active", objective: "not published" };
  const obs = goalObservation({ method: "thread/goal/updated", params: { goal } }, "fixture", time);
  assert.equal(goalObservation({ result: { goal } }, "other", time), null);
  assert.ok(obs && !("objective" in obs));
  const stage = { additionalContextTokens: 1, toolCalls: 1, contextTokensPerTool: 1, durationMinutes: 1, expectedGoalTokens: 6 };
  assert.ok(assessLanding(emptyUsage(), stage, undefined, now, obs).reasons.includes("goal:stage-exceeds-budget"));
  assert.equal(assessLanding(emptyUsage(), stage, undefined, now + 1_000_000, obs).goal, null);
  const snapshot = {
    schema: "parallel-engine.published-observation/v1", recordedAt: time, expiresAt: "2026-11-25T05:05:00Z",
    sessionRef: "f".repeat(24),
    usage: { shortTerm: { windowMinutes: 300, usedPct: 2, observedAt: time } },
  };
  assert.equal(observationForChat(snapshot, now)?.shortTerm?.remainingPct, 98);
  assert.equal(observationForChat(snapshot, now + 300_000)?.safeLanding, null);
  assert.equal(observationForChat(snapshot, now + 300_000)?.shortTerm, null);
  assert.equal(observationForChat({ ...snapshot, sessionRef: "sensitive" }, now), null);
  const dir = await mkdtemp(join(tmpdir(), "rollout-thread-"));
  try {
    const path = join(dir, "rollout-test.jsonl");
    const id = "e2b399fa-545a-448b-aad1-31be690ee655";
    await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id, other: "private" } }) + "\n");
    assert.equal(await rolloutThreadId(path), id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
