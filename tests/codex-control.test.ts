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
  assert.deepEqual(f.evidence,[{line:2,quote:"retry requires approval"},{line:4,quote:"共有workerは維持"}]);
  assert.throws(()=>validateCandidateFinding(JSON.stringify({...data,evidenceLines:[3]}),excerpt));
  assert.throws(()=>validateCandidateFinding(JSON.stringify({...data,evidenceLines:[2,2]}),excerpt));
  assert.throws(()=>validateCandidateFinding(JSON.stringify({...data,evidenceLines:[]}),excerpt));
});
