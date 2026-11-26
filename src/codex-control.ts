import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

/** Explicit, bounded read-only CLI delegation. Never changes trust or approvals. */
export function readOnlyArgs(prompt: string): string[] {
  if (!prompt.trim() || prompt.length > 1800 || /\x00/.test(prompt)) throw new Error("invalid bounded task");
  return ["exec", "--model", "gpt-6.2-sol", "-c", 'model_reasoning_effort="high"',
    "-c", 'model_provider="openai"', "-c", 'approval_policy="never"', "--sandbox", "read-only",
    "--ephemeral", "--json", "読み取り専用。指定された作業場内の資料のみを確認し、変更・外部操作・追加承認・ネット検索は行わない。\n" + prompt];
}

export function summarizeReadOnly(stdout: string, exitCode: number | null, timedOut: boolean) {
  let answer: string | null = null;
  let usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number } | null = null;
  let completed = false;
  let failed = false;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === "turn.failed" || event.type === "error") failed = true;
      if (event.type === "item.completed" && event.item?.type === "agent_message"
        && typeof event.item.text === "string") answer = event.item.text;
      if (event.type === "turn.completed") {
        completed = true;
        const { input_tokens, cached_input_tokens, output_tokens } = event.usage ?? {};
        if ([input_tokens, cached_input_tokens, output_tokens].every(n => Number.isSafeInteger(n) && n >= 0)
          && cached_input_tokens <= input_tokens)
          usage = { inputTokens: input_tokens, cachedInputTokens: cached_input_tokens, outputTokens: output_tokens };
      }
    } catch { /* Non-event diagnostics and partial JSONL are not returned. */ }
  }
  const status = timedOut ? "timeout" : exitCode === 0 && completed && !failed && answer ? "completed" : "failed";
  if (status !== "completed") answer = null;

  const answerLimit = 2400;
  const answerTruncated = answer !== null && answer.length > answerLimit;
  if (answer !== null && answerTruncated) {
    const splitsSurrogatePair = /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(answer.slice(answerLimit - 1, answerLimit + 1));
    answer = answer.slice(0, splitsSurrogatePair ? answerLimit - 1 : answerLimit);
  }

  return { status,
    modelRequested: "gpt-6.2-sol", effortRequested: "high", scope: "read-only",
    answer, answerTruncated, usage };
}

export function runReadOnly(executable: string, prompt: string) {
  if (!isAbsolute(executable)) throw new Error("absolute Codex executable required");
  const args = readOnlyArgs(prompt);
  const env = { ...process.env };
  // Require the existing ChatGPT login; do not fall back to metered API-key use.
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  const options = { cwd: process.cwd(), env, windowsHide: true, encoding: "utf8" as const,
    stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"], maxBuffer: 2 * 1024 * 1024 };
  const login = spawnSync(executable, ["login", "status"], { ...options, timeout: 10000 });
  if (login.status !== 0 || !/Logged in using ChatGPT/i.test(login.stdout + "\n" + login.stderr))
    throw new Error("existing ChatGPT login not verified");
  // Closed stdin prevents a non-interactive child waiting indefinitely for piped input.
  const run = spawnSync(executable, args, { ...options, timeout: 90000 });
  return summarizeReadOnly(run.stdout ?? "", run.status, run.error?.code === "ETIMEDOUT");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error("usage: codex:read <absolute Codex executable> <bounded read-only task>");
    const result = runReadOnly(process.argv[2], process.argv[3]);
    console.log(JSON.stringify(result));
    if (result.status !== "completed") process.exitCode = 1;
  } catch { console.error("Codex read-only delegation unavailable or invalid"); process.exitCode = 1; }
}
