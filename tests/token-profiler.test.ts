import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyzeCodexLogs } from "../src/codex-usage.ts";
import { ParallelEngine } from "../src/engine.ts";
import { createCompactTools } from "../src/compact-tools.ts";
import { LocalStore } from "../src/store.ts";
import { profileChat } from "../src/chat-profiler.ts";
import { compareCache, contextPacket } from "../src/context-packet.ts";

const usage = (input_tokens: number, cached_input_tokens: number, output_tokens: number, reasoning_output_tokens: number) => ({
  input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens: input_tokens + output_tokens,
});
const event = (type: string, payload: object) => JSON.stringify({type, payload});
const task = (type: string, turn_id: string) => event("event_msg", {type, turn_id});
const count = (total: ReturnType<typeof usage>, last: ReturnType<typeof usage>) =>
  event("event_msg", {type:"token_count",info:{total_token_usage:total,last_token_usage:last,model_context_window:1000}});
const meta = (id: string) => event("session_meta", {id,base_instructions:"SECRET-FIXTURE"});
const context = (turn_id: string) => event("turn_context", {turn_id,model:"gpt-6.2-sol",effort:"high"});
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "token-profiler-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const save = async (name: string, rows: string[]) => {
    const file = join(dir, `rollout-${name}.jsonl`);
    await writeFile(file, rows.join("\n"));
    return file;
  };
  return {dir, save};
}

test("counts cumulative snapshots, request deltas and completed turns once across overlapping files", async t => {
  const {dir, save} = await fixture(t);
  const first = usage(100,50,10,3), second = usage(120,80,16,8), total = usage(220,130,26,11);
  const prefix = [meta("test-session"),task("task_started","a"),context("a"),count(first,first),task("task_complete","a")];
  const full = await save("full", [...prefix, task("task_started","b"), context("b"), count(first,first),
    count(total,second), task("task_complete","b"), '{"incomplete":']);
  await save("prefix", prefix);
  const result = await analyzeCodexLogs([dir,full]);
  assert.equal(result.files,2);
  assert.equal(result.duplicateFiles,1);
  assert.equal(result.sessions[0].corruptLines,1);
  assert.equal(result.sessions[0].duplicates,1);
  assert.equal(result.sessions[0].requests,2);
  assert.deepEqual(result.cumulative,total);
  assert.deepEqual(result.observed,total);
  assert.deepEqual(result.sessions[0].turns.map(turn => turn.observed),[first,second]);
  assert.ok(!JSON.stringify(result).includes("SECRET-FIXTURE"));
  assert.ok(!JSON.stringify(result).includes("test-session"));
});

test("keeps unanchored cumulative balances separate and rejects incompatible copies", async t => {
  const {save} = await fixture(t);
  const partial = await save("partial",[meta("partial"),context("a"),count(usage(200,90,8,3),usage(20,5,2,1)),
    count(usage(220,100,10,4),usage(20,10,2,1)),event("compacted",{})]);
  const first = await save("conflict1",[meta("conflict"),count(usage(10,0,3,0),usage(10,0,3,0))]);
  const next = await save("conflict2",[meta("conflict"),count(usage(11,0,3,0),usage(11,0,3,0))]);
  const result = await analyzeCodexLogs([partial,first,next]);
  assert.equal(result.conflictingSessions,1);
  assert.equal(result.sessions[0].unanchored,1);
  assert.equal(result.sessions[0].turns[0].lastRequest?.contextCurrent,false);
  assert.deepEqual(result.cumulative,usage(220,100,10,4));
  assert.deepEqual(result.observed,usage(20,10,2,1));
});

test("numeric publication is explicit, allowlisted and never publishes an active turn", async t => {
  const {dir,save} = await fixture(t);
  const active = usage(100,0,12,9), complete = usage(50,0,5,1);
  const input = await save("input",[meta("private"),context("a"),count(complete,complete),task("task_complete","a"),
    context("b"),count(usage(150,0,17,10),active)]);
  const store = new LocalStore(join(dir,".parallel-state"));
  const call = createCompactTools(dir,store,{infer:async () => "unused"});
  assert.deepEqual((await call("context",{op:"usage"}) as any).snapshot,null);
  const script = resolve("src/profiler-cli.ts");
  const publish = spawnSync(process.execPath,[script,"publish",input],{cwd:dir,encoding:"utf8"});
  assert.equal(publish.status,0,publish.stderr);
  const report = JSON.parse(publish.stdout);
  assert.deepEqual(report.usage,complete);
  assert.equal(report.lastRequestContextEstimatePct,5.5);
  assert.ok(!JSON.stringify(report).includes("private"));
  const publicResult = await call("context",{op:"usage",ref:input}) as any;
  assert.deepEqual(publicResult.snapshot,report);
  const footer = spawnSync(process.execPath,[script,"footer",input],{cwd:dir,encoding:"utf8"});
  assert.equal(footer.status,0,footer.stderr);
  assert.match(footer.stdout,/圧縮率 取得不能/);
  await writeFile(join(dir,".parallel-state","published-token-usage.json"),JSON.stringify({...report,secret:"SECRET-FIXTURE"}));
  assert.ok(!JSON.stringify(await call("context",{op:"usage"})).includes("SECRET-FIXTURE"));
  await assert.rejects(call("context",{op:"project",ref:"rollout-input.jsonl"}),/scope/);
});

test("Parallel Engine profile is an opt-in local estimate with resume coverage", async () => {
  const packet = {id:"profile",goal:"確認",steps:[{id:"one",kind:"infer" as const,role:"STANDARD" as const,input:"日本語"}]};
  const options = {provider:{infer:async ()=>"完了"}};
  const plain = await new ParallelEngine(options).run(packet);
  const engine = new ParallelEngine({...options, profileTokens:true});
  const measured = await engine.run(packet);
  assert.equal(plain.tokenProfile,undefined);
  assert.equal(measured.tokenProfile?.processedInputBytes,Buffer.byteLength("確認\n\n日本語"));
  assert.equal(measured.tokenProfile?.estimatedProcessedInputTokens,plain.estimatedInputTokens);
  const resumed = await engine.run(packet,measured.steps);
  assert.equal(resumed.tokenProfile?.inputMetricsPartial,true);
  assert.equal(resumed.tokenProfile?.processedInputBytes,0);
});
test("ordinary chat shares cover visible samples only", () => {
  const report = profileChat({ samples: { userInput: { text: "Hello", complete: true },
    mcpResults: { text: "Long result" }, reasoning: { text: "untrusted" }, cachedInput: { text: "untrusted" } },
  observedModelRequests: 2 });
  assert.equal(report.categories.userInput.coverage, "estimated");
  assert.equal(report.categories.mcpResults.coverage, "partial");
  assert.equal(report.categories.modelRequests.coverage, "partial");
  assert.equal(report.categories.reasoning.coverage, "unavailable");
  assert.equal(report.categories.cachedInput.value, null);
  assert.equal(report.fullChatTotal, null);
  assert.equal(Object.values(report.observedSharesPct).reduce((a, b) => a + b, 0), 100);
});

test("ordinary chat counts a visible observation once and retains genuinely repeated calls", () => {
  const result = { id: "tool-1", category: "mcpResults", text: "Readable fixture", complete: true };
  const unique = profileChat({ observations: [result] });
  const repeated = profileChat({ observations: [result, { ...result, id: "tool-2", complete: false }, result] });
  assert.equal(repeated.observedEstimate, 2 * unique.observedEstimate!);
  assert.equal(repeated.duplicateObservations, 1);
  assert.equal(repeated.categories.mcpResults.coverage, "partial");
  assert.equal(repeated.estimate.ordinaryChatErrorPct, null);
  assert.throws(() => profileChat({ observations: [result, { ...result, category: "canonical" }] }), /conflicting/);
});

test("stable packet prefix survives a dynamic revision and a duplicate", () => {
  const fixed = { ref: "guide", revision: "r1", evidenceRef: "a1", text: "guide", stable: true };
  const changing = { ref: "task", revision: "r1", evidenceRef: "b1", text: "first", stable: false };
  const initial = contextPacket([fixed, changing]);
  const later = contextPacket([fixed, fixed, { ...changing, revision: "r2", text: "second" }]);
  assert.equal(later.stableFingerprint, initial.stableFingerprint);
  assert.equal(later.duplicates, 1);
  assert.equal(later.body.split("\n").length, 2);
  const before = { input: 100, cachedInput: 80, output: 2, requests: 2, durationMs: 10 };
  const { before: a, after: b } = compareCache(before, { ...before, input: 90, cachedInput: 50 });
  assert.ok(b.total < a.total && b.uncachedInput > a.uncachedInput);
});
