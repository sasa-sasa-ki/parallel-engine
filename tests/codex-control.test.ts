import test from "node:test";
import assert from "node:assert/strict";
import { readOnlyArgs, summarizeReadOnly } from "../src/codex-control.ts";
import { validateCandidateFinding } from "../src/specialist.ts";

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
    answer:"0.3.0",usage:{inputTokens:100,cachedInputTokens:0,outputTokens:3},
  });
  assert.equal(summarizeReadOnly(lines, null, true).answer, null);
  assert.equal(summarizeReadOnly(lines, 1, false).status,"failed");
  assert.equal(summarizeReadOnly(lines.split("\n")[0],0,false).status,"failed");
});

test("specialist selects verified line IDs; CPU restores exact original quotes", () => {
  const excerpt = "2: retry requires approval\n4: 共有workerは維持";
  const data = {conclusion:"承認が必要",evidenceLines:[2,4],uncertainty:"なし",nextCheck:"承認を確認"};
  const f = validateCandidateFinding(JSON.stringify(data),excerpt);
  assert.deepEqual(f.evidence,[{line:2,quote:"retry requires approval"},{line:4,quote:"共有workerは維持"}]);
  assert.throws(()=>validateCandidateFinding(JSON.stringify({...data,evidenceLines:[3]}),excerpt));
  assert.throws(()=>validateCandidateFinding(JSON.stringify({...data,evidenceLines:[2,2]}),excerpt));
  assert.throws(()=>validateCandidateFinding(JSON.stringify({...data,evidenceLines:[]}),excerpt));
});
