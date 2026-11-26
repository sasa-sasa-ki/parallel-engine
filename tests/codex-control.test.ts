import test from "node:test";
import assert from "node:assert/strict";
import { readOnlyArgs, summarizeReadOnly } from "../src/codex-control.ts";
import { validateCandidateFinding, validateStructuredFinding, selectSpecialistRoles, runSpecialist } from "../src/specialist.ts";
import { LocalStore } from "../src/store.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("CLI requires bounded task and preserves read-only settings", () => {
  const args = readOnlyArgs("package.jsonのversion");
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  assert.ok(args.includes("--ephemeral"));
  assert.ok(args.includes('approval_policy="never"'));
  assert.ok(!args.includes("--trust"));
  assert.throws(() => readOnlyArgs(" "));
  assert.throws(() => readOnlyArgs("x".repeat(1801)));
});

test("CLI receipt uses completed JSONL only and retains zero cache", () => {
  const lines = [
    {type:"item.completed", item:{type:"agent_message",text:"0.3.0"}},
    {type:"turn.completed",usage:{input_tokens:100,cached_input_tokens:0,output_tokens:3}},
  ].map(value=>JSON.stringify(value)).join("\n");
  assert.deepEqual(summarizeReadOnly(lines, 0, false), {
    status:"completed",modelRequested:"gpt-6.2-sol",effortRequested:"high",scope:"read-only",
    answer:"0.3.0",answerTruncated:false,usage:{inputTokens:100,cachedInputTokens:0,outputTokens:3},
  });
});

test("CLI receipt reports truncation without splitting a surrogate pair", () => {
  const prefix = "x".repeat(2398);
  const emoji = "\u{1F600}";
  const exact = prefix + emoji;
  for (const [input, expected, truncated] of [
    [exact, exact, false],
    [exact + "x", exact, true],
    [prefix + "x" + emoji, prefix + "x", true],
  ] as const) {
    const lines = [
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: input } }),
      JSON.stringify({ type: "turn.completed" }),
    ].join("\n");
    const result = summarizeReadOnly(lines, 0, false);
    assert.equal(result.status, "completed");
    assert.equal(result.answer, expected);
    assert.equal(result.answerTruncated, truncated);
  }
});

test("CLI receipt suppresses answers and truncation on failure or timeout", () => {
  const longMessage = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "x".repeat(2401) } });
  const emptyMessage = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "" } });
  const completion = JSON.stringify({ type: "turn.completed" });
  const lines = [longMessage, completion].join("\n");
  for (const [stdout, exitCode, timedOut, status] of [
    [lines, null, true, "timeout"],
    [lines, 1, false, "failed"],
    [longMessage, 0, false, "failed"],
    [[lines, JSON.stringify({ type: "turn.failed" })].join("\n"), 0, false, "failed"],
    [[emptyMessage, completion].join("\n"), 0, false, "failed"],
  ] as const) {
    const result = summarizeReadOnly(stdout, exitCode, timedOut);
    assert.equal(result.status, status);
    assert.equal(result.answer, null);
    assert.equal(result.answerTruncated, false);
  }
});

test("specialist selects verified line IDs; CPU restores exact original quotes", () => {
  const excerpt = "2: retry requires approval\n4: 共有workerは維持";
  const data = {conclusion:"承認が必要",evidenceLines:[2,4],uncertainty:"なし",nextCheck:"承認を確認"};
  const f = validateCandidateFinding(JSON.stringify(data),excerpt);
  assert.deepEqual(f, {conclusion:"承認が必要",uncertainty:"なし",nextCheck:"承認を確認",
    evidence:[{line:2,quote:"retry requires approval"},{line:4,quote:"共有workerは維持"}]});
  assert.throws(()=>validateCandidateFinding(JSON.stringify({...data,evidenceLines:[3]}),excerpt));
  assert.throws(()=>validateCandidateFinding(JSON.stringify({...data,evidenceLines:[2,2]}),excerpt));
  assert.throws(()=>validateCandidateFinding(JSON.stringify({...data,evidenceLines:[]}),excerpt));
});

test("short specialist distinguishes supported and insufficient judgments and validates source IDs", () => {
  const excerpt="1: 通常は再試行可能。\n2: ただし管理者承認待ちの場合は禁止。\n3: 現在は承認待ち。";
  const supported={judgment:"supported",conclusion:"再試行不可",uncertainty:"承認待ちの例外を適用",nextCheck:"承認状態",evidenceLines:[2,3],candidateLines:[1]};
  const f=validateStructuredFinding(JSON.stringify(supported),excerpt);
  assert.equal(f.judgment,"supported");assert.deepEqual(f.evidence.map(e=>e.line),[2,3]);
  const insufficient={judgment:"insufficient",conclusion:"判定保留",uncertainty:"承認状態が不足",nextCheck:"承認状態",evidenceLines:[]};
  assert.equal(validateStructuredFinding(JSON.stringify(insufficient),excerpt).judgment,"insufficient");
  for(const invalid of [{...supported,evidenceLines:[]},{...supported,evidenceLines:[9]},{...supported,evidenceLines:[2,2]},{...supported,candidateLines:[2]},{...supported,judgment:"unknown"}]) assert.throws(()=>validateStructuredFinding(JSON.stringify(invalid),excerpt));
  assert.throws(()=>validateStructuredFinding(JSON.stringify(supported,null,2),excerpt));
  assert.throws(()=>validateStructuredFinding(JSON.stringify(supported).replace('"judgment":"supported"','"judgment":"supported","judgment":"supported"'),excerpt));
  assert.deepEqual(selectSpecialistRoles(undefined,true),["STANDARD"]);
  assert.deepEqual(selectSpecialistRoles(["CODING-SPECIALIST","REASON-REVIEW"],true),["CODING-SPECIALIST","REASON-REVIEW"]);
  assert.throws(()=>selectSpecialistRoles(["FAST","FAST"],true));
});
test("insufficient specialist result is not a successful receipt; no automatic retry", async()=>{
 const root=await mkdtemp(join(tmpdir(),"specialist-short-"));
 try {
  let requests=0;const result=await runSpecialist({id:"insufficient-test",goal:"承認状況を判断",dag:false,store:new LocalStore(root),source:{excerpt:"1: 再試行には承認が必要。",evidenceRef:"a".repeat(24),incomplete:true},provider:{infer:async()=>{requests++;return JSON.stringify({judgment:"insufficient",conclusion:"保留",uncertainty:"承認状態が不明",nextCheck:"承認状態を確認",evidenceLines:[1]})}}});
  assert.equal(requests,1);assert.equal(result.status,"failed");assert.equal(result.specialist?.findings[0]?.judgment,"insufficient");assert.equal(result.specialist?.semanticValidation,"unverified");assert.equal(result.specialist?.inference?.measuredTokens,null);
 }finally{await rm(root,{recursive:true,force:true});}
});
