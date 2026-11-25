import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { resumeCheckpoint, saveCheckpoint } from "../src/landing-checkpoint.ts";
import { observeRolloutLines, rolloutSource } from "../src/rollout-observation.ts";
import { assessLanding, calibrateLandingReserves, readLanding } from "../src/safe-landing.ts";
import { LocalStore } from "../src/store.ts";
import { emptyUsage, observeAccountActivity, observeAppServer } from "../src/usage-observation.ts";
import { observationForChat } from "../src/published-observation.ts";

const start = Date.parse("2026-11-24T08:00:00.000Z");
const date = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
const counters = (n: number) => ({ input_tokens: n, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: n });
const quota = { primary: { usedPercent: 8, windowDurationMins: 300 },
  secondary: { usedPercent: 42, windowDurationMins: 10080 } };
const tokenEvent = (minutes: number, used: number, cumulative: number, rate_limits?: unknown) => JSON.stringify({
  timestamp: date(minutes), type: "event_msg", payload: { type: "token_count", rate_limits,
    info: { model_context_window: 100_000, last_token_usage: counters(used), total_token_usage: counters(cumulative) } },
});

test("thresholds, context reserve, and recent growth guard large work", () => {
  for (const [used, state] of [[69_999, "NORMAL"], [70_000, "CAUTION"], [85_000, "LANDING"], [90_000, "LANDING"]] as const) {
    const usage = observeRolloutLines([tokenEvent(0, used, 500_000, quota)]);
    const result = assessLanding(usage, null, undefined, start);
    assert.equal(result.state, state);
    assert.equal(result.canStartLargeStage, used < 70_000);
    assert.equal(result.context?.usedTokens, used);
    assert.equal(usage.sessionTokens?.value, 500_000);
  }
  const usage = observeRolloutLines([tokenEvent(0, 30_000, 500_000), tokenEvent(1, 70_000, 570_000)]);
  const stage = { additionalContextTokens: 5000, toolCalls: 5, contextTokensPerTool: 1000, durationMinutes: 1 };
  const result = assessLanding(usage, stage, undefined, start + 60_000);
  assert.equal(result.state, "LANDING");
  assert.equal(result.estimatedStageTokens, 40_000);
  assert.equal(result.requiredContextTokens, 56_000);
  assert.equal(usage.recentRequestTokens?.value, 70_000);
  assert.throws(() => assessLanding(usage, { ...stage, toolCalls: -1 }), /invalid stage budget/);
});

test("landing reserve reflects scope, forecast, and missing observations", () => {
  const usage = observeRolloutLines([tokenEvent(0, 69_999, 100_000, quota)]);
  const stage = { additionalContextTokens: 0, toolCalls: 0, contextTokensPerTool: 0, durationMinutes: 0 };
  const assess = (plan: typeof stage & { landingScope?: "reconcile" | "release" } = stage) =>
    assessLanding(usage, plan, undefined, start);
  assert.equal(assess().reserveTokens, 12_000);
  assert.equal(assess({ ...stage, additionalContextTokens: 4_000 }).reserveTokens, 16_000);
  assert.equal(assess({ ...stage, landingScope: "reconcile" }).reserveTokens, 12_000);
  assert.equal(assess({ ...stage, landingScope: "release" }).reserveTokens, 16_000);
  assert.equal(assess({ ...stage, landingScope: "release", additionalContextTokens: 14_001 }).state, "LANDING");
  assert.equal(assessLanding(usage, stage, {
    cautionPct: 70, preparePct: 85, landingPct: 90, reserveTokens: 5_000, maxContextAgeMs: 60_000, maxRateAgeMs: 60_000,
  }, start).reserveTokens, 5_000);
});

test("four landing modes reserve separately from quota and emergency only saves", () => {
  const usage = observeRolloutLines([tokenEvent(0, 20_000, 100_000, quota)]);
  const stage = { additionalContextTokens: 0, toolCalls: 0, contextTokensPerTool: 0, durationMinutes: 0 };
  for (const [landingMode, tokens] of [["emergency", 4_000], ["light", 12_000], ["standard", 16_000], ["full", 40_000]] as const) {
    const result = assessLanding(usage, { ...stage, landingMode }, undefined, start);
    assert.equal(result.reserveTokens, tokens);
    assert.equal(result.checkpointOnly, landingMode === "emergency");
    assert.equal(result.canStartNewStage, landingMode !== "emergency");
    assert.equal(result.shortTerm?.remainingPct, 92);
  }
  const tight = observeRolloutLines([tokenEvent(0, 80_000, 100_000, quota)]);
  const full = assessLanding(tight, { ...stage, landingMode: "full" }, undefined, start);
  assert.equal(full.requiredContextTokens, 40_000);
  assert.equal(full.reserveTokens, 4_000);
  assert.equal(full.checkpointOnly, true);
  assert.deepEqual(calibrateLandingReserves([{ mode: "standard", peakContextIncrease: 28_263 }]),
    { emergency: 4_000, light: 12_000, standard: 36_000, full: 40_000 });
});

test("account activity only exposes documented counters and preserves missing days", () => {
  const row = { result: { summary: { lifetimeTokens: 15, peakDailyTokens: -1, email: "sensitive" },
    dailyUsageBuckets: [{ startDate: "2026-11-21", tokens: 0 }, { startDate: "2026-11-23", tokens: 15, accountId: "sensitive" }] } };
  const usage = observeAccountActivity(row, date(0));
  assert.equal(usage?.ordinaryChatCoverage, "unknown");
  assert.equal(usage?.summary.peakDailyTokens, null);
  assert.deepEqual(usage?.dailyUsageBuckets, [{ startDate: "2026-11-21", tokens: 0 }, { startDate: "2026-11-23", tokens: 15 }]);
  assert.ok(!JSON.stringify(usage).includes("sensitive"));
  assert.equal(observeAccountActivity({ result: { dailyUsageBuckets: [{ startDate: "2026-02-30", tokens: 1 }] } }, date(0))?.dailyUsageBuckets, null);
});

test("App Server notifications keep thread usage and Codex pool observations distinct", () => {
  const limits = observeAppServer({ method: "account/rateLimits/updated", params: { rateLimits: quota } }, date(0));
  const thread = observeAppServer({ method: "thread/tokenUsage/updated", params: {
    threadId: "sensitive", turnId: "sensitive", tokenUsage: { modelContextWindow: 100_000, last: { totalTokens: 20_000 }, total: { totalTokens: 83_000 } },
  } }, date(0));
  assert.equal(limits.longTerm?.remainingPct, 58);
  assert.equal(limits.context, null);
  assert.equal(thread.context?.usedPct, 20);
  assert.equal(thread.sessionTokens?.value, 83_000);
  assert.equal(thread.shortTerm, null);
  assert.ok(!JSON.stringify(thread).includes("sensitive"));
});

test("published observations fail closed when quotas age and exclude extra fields", () => {
  const usage = observeRolloutLines([tokenEvent(0, 20_000, 500_000, quota)]);
  const published = { schema: "parallel-engine.published-observation/v1", recordedAt: date(0),
    usage: { ...usage, accountId: "sensitive" }, session: { observedAt: date(0), cumulative: counters(500_000),
      observed: counters(20_000), requests: 1, id: "sensitive" } };
  const fresh = observationForChat(published, start);
  assert.equal(fresh?.safeLanding, "NORMAL");
  assert.equal(fresh?.session?.observed.total_tokens, 20_000);
  assert.ok(!JSON.stringify(fresh).includes("sensitive"));
  const stale = observationForChat(published, start + 6 * 60_000);
  assert.equal(stale?.safeLanding, "CAUTION");
  assert.equal(stale?.canStartLargeStage, false);
  assert.equal(stale?.shortTerm, null);
  assert.equal(stale?.lastObservedAt.shortTerm, date(0));
  const checkpointed = observationForChat({ ...published, checkpointedAt: date(0) }, start);
  assert.equal(checkpointed?.safeLanding, "CHECKPOINTED");
  assert.equal(checkpointed?.canStartLargeStage, false);
  assert.equal(observationForChat({ ...published, checkpointedAt: date(1) }, start)?.safeLanding, "NORMAL");
});

test("rate limits use their own windows and stale observations never fabricate headroom", () => {
  const snapshot = observeAppServer({ result: { rateLimitsByLimitId: { codex: {
    primary: { usedPercent: 92, windowDurationMins: 10080, resetsAt: start / 1000 + 180 },
  } } } }, date(0));
  assert.equal(snapshot.shortTerm, null);
  assert.equal(snapshot.longTerm?.remainingPct, 8);
  assert.equal(assessLanding(snapshot, null, undefined, start).state, "LANDING");
  assert.equal(assessLanding(snapshot, null, undefined, start + 240_000).longTerm, null);
  assert.equal(assessLanding(snapshot, null, undefined, start + 240_000).state, "CAUTION");
  const limited = observeAppServer({ result: { rateLimits: { rateLimitReachedType: "example" } } }, date(0));
  assert.equal(assessLanding(limited, null, undefined, start).state, "LANDING");
  const separate = observeAppServer({ result: { rateLimits: {
    limitId: "other", primary: { usedPercent: 100, windowDurationMins: 300 },
  } } }, date(0));
  assert.equal(separate.shortTerm, null);
  const unavailable = assessLanding(emptyUsage(), {
    additionalContextTokens: 10_000, toolCalls: 3, contextTokensPerTool: 500, durationMinutes: 2,
  }, undefined, start);
  assert.equal(unavailable.state, "PREPARE");
  assert.equal(unavailable.coverage.context, "unavailable");
});

test("compaction invalidates stale context but preserves session and independent quota observations", () => {
  const compact = JSON.stringify({ timestamp: date(1), type: "compacted" });
  const rate = { primary: { used_percent: 84, window_minutes: 300 } };
  const usage = observeRolloutLines([tokenEvent(0, 92_000, 500_000, rate), compact, tokenEvent(2, 92_000, 500_000)]);
  assert.equal(usage.context, null);
  assert.equal(usage.sessionTokens?.value, 500_000);
  assert.equal(usage.shortTerm?.usedPct, 84);
  const resumed = observeRolloutLines([tokenEvent(0, 92_000, 500_000), compact, tokenEvent(2, 35_000, 535_000)]);
  assert.equal(resumed.context?.remainingTokens, 65_000);
  assert.equal(resumed.contextGrowth, null);
});

test("landing detects a rapid quota decline and forecasts within the same reset window", () => {
  const limits = (usedPercent: number, reset = 300) => ({
    primary: { usedPercent, windowDurationMins: 300, resetsAt: start / 1000 + reset * 60 },
    secondary: quota.secondary,
  });
  const observed = (first: number, second: number, reset = 300) => observeRolloutLines([
    tokenEvent(0, 20_000, 20_000, limits(first)),
    tokenEvent(1, 20_000, 40_000, limits(second, reset)),
    tokenEvent(2, 20_000, 60_000, limits(second, reset)),
  ]);
  const now = start + 2 * 60_000;
  const stage = { additionalContextTokens: 5_000, toolCalls: 0, contextTokensPerTool: 0, durationMinutes: 4 };
  assert.deepEqual(assessLanding(observed(20, 31), null, undefined, now).reasons, ["shortTerm:rapid-decline"]);
  assert.equal(assessLanding(observed(63, 69), stage, undefined, now).state, "LANDING");
  assert.equal(assessLanding(observed(20, 31, 301), null, undefined, now).state, "NORMAL");
  const stale = assessLanding(observed(20, 31), stage, undefined, start + 8 * 60_000);
  assert.equal(stale.state, "PREPARE");
  assert.equal(stale.canStartNewStage, false);
  assert.ok(stale.reasons.includes("shortTerm:expired"));
});

test("shared observations distinguish expiry, read failures, and zero remaining", async t => {
  const root = await mkdtemp(join(tmpdir(), "landing-publication-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new LocalStore(root);
  const now = Date.now();
  const recordedAt = new Date(now).toISOString(), expiresAt = new Date(now + 300_000).toISOString();
  const path = join(root, "published-codex-observation.json");
  assert.equal((await store.codexObservation()).status, "unpublished");
  await writeFile(path, "{");
  assert.equal((await store.codexObservation()).status, "observation-failed");
  const snapshot = { schema: "parallel-engine.published-observation/v1", recordedAt, expiresAt,
    sessionRef: "1".repeat(24), usage: { shortTerm: { windowMinutes: 300, usedPct: 100, observedAt: recordedAt } } };
  await store.publishObservation(snapshot);
  const available = await store.codexObservation();
  assert.equal(available.status, "available");
  assert.equal(available.observation?.shortTerm?.remainingPct, 0);
  await store.publishObservation({ ...snapshot, recordedAt: date(0), expiresAt: date(5) });
  assert.deepEqual(await store.codexObservation(), {
    status: "expired", reason: "公開期限を過ぎたか、検証できる期限がありません。",
    nextSafeAction: "選択したセッションを共有checkoutへ再公開してください。", observation: null,
  });
});

test("partial writes and communication failure are recoverable and do not expose raw data", async t => {
  const root = await mkdtemp(join(tmpdir(), "landing-rollout-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = join(root, "rollout-test.jsonl");
  await writeFile(log, tokenEvent(0, 69_000, 500_000) + "\n" + tokenEvent(1, 94_000, 594_000));
  assert.equal((await rolloutSource(log).read()).context?.usedTokens, 69_000);
  assert.equal((await readLanding({ async read() { throw new Error("sensitive transport payload"); } })).usage.source, "unavailable");
});

test("checkpoint captures Git and resumes only after outstanding tasks are reconciled", async t => {
  const root = await mkdtemp(join(tmpdir(), "landing-checkpoint-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-b", "test");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "init");
  await writeFile(join(root, "pending file.txt"), "local data");
  const store = new LocalStore(join(root, ".state"));
  const brief = { goal: "safe landing test", constraints: ["preserve the workspace"], completed: [],
    current: "validation pending", pending: [], unverified: ["CI"], references: ["project.md"], pullRequests: ["#2"],
    ci: ["pending"], externalTasks: [{ id: "external-run", receipt: null }], nextSafeAction: "inspect receipt",
    verification: ["targeted check passed"], canonical: { state: "read-back", ref: "repo@sha:memory/sessions/task.md" } };
  const saved = await saveCheckpoint(root, store, "session", brief);
  assert.equal(saved.state, "CHECKPOINTED");
  assert.equal(saved.readBack, true);
  assert.equal(saved.git.branch, "test");
  assert.equal(saved.git.changedFiles[0].path, "pending file.txt");
  const resumed = await resumeCheckpoint(root, store, "session");
  assert.equal(resumed.needsReconciliation, true);
  assert.deepEqual(resumed.requiresExternalStatus, brief.externalTasks);
  assert.equal(resumed.handoff.nextSafeAction, brief.nextSafeAction);
  assert.deepEqual(resumed.handoff.canonical, brief.canonical);
  assert.deepEqual(resumed.handoff.verification, brief.verification);
  await assert.rejects(saveCheckpoint(root, store, "session", { ...brief, nextSafeAction: "" }), /bounded/);
  assert.equal((await resumeCheckpoint(root, store, "session")).handoff.nextSafeAction, brief.nextSafeAction);

  const cli = fileURLToPath(new URL("../src/landing-cli.ts", import.meta.url));
  const rollout = join(root, "rollout.jsonl"), briefPath = join(root, "brief.json");
  await writeFile(rollout, tokenEvent(0, 10_000, 100_000, quota) + "\n");
  await writeFile(briefPath, JSON.stringify(brief));
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [cli, "recipe", ...args], { cwd: root, encoding: "utf8" }));
  const receipt = run("checkpoint", "session", rollout, briefPath);
  assert.equal(receipt.readBack, true);
  assert.equal(receipt.observation.coverage.context, "unavailable");
  const restored = run("resume", "session", rollout);
  assert.equal(restored.needsReconciliation, true);
  assert.deepEqual(restored.handoff, resumed.handoff);
  assert.equal(restored.git.priorHead, saved.git.head);
});
