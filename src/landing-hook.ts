import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { rolloutSource, rolloutThreadId } from "./rollout-observation.ts";
import { readLanding, type StageBudget } from "./safe-landing.ts";
import { record } from "./usage-observation.ts";
import { LocalStore } from "./store.ts";

const actions: Record<string, string> = {
  CAUTION: "残量と予定工程を確認し、大型工程を見送る。",
  PREPARE: "大型工程の開始を見送り、変更・検証・task ID・次の操作を短く整理する。",
  LANDING: "新規工程を止め、安全な区切りまで最小の確認を行う。GitとCI、task ID/receipt、nextSafeActionをチェックポイントに保存し、未完了を報告する。",
};

async function main() {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 4 * 1024 * 1024) return;
    chunks.push(chunk);
  }
  const input = record(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  const event = input.hook_event_name;
  const transcript = input.transcript_path;
  if ((event !== "UserPromptSubmit" && event !== "PostToolUse" && event !== "PreCompact" && event !== "PostCompact")
    || typeof transcript !== "string"
    || !/^rollout-.*\.jsonl$/i.test(basename(transcript))) return;
  const directory = fileURLToPath(new URL("../.parallel-state/codex-hook/", import.meta.url));
  const key = createHash("sha256").update(transcript).digest("hex");
  const file = join(directory, key + ".txt");
  const thread = await rolloutThreadId(transcript).catch(() => null);
  const store = new LocalStore(fileURLToPath(new URL("../.parallel-state/", import.meta.url)));
  const stage = thread ? await store.get("landing-stage-" + thread).catch(() => null) as StageBudget | null : null;
  const { assessment } = await readLanding(rolloutSource(transcript), stage);
  const state = assessment.state;
  const notification = `${state}:${assessment.landingMode}`;
  const previous = await readFile(file, "utf8").catch(() => "");
  if (previous === notification || !previous && state === "NORMAL") return;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, notification, "utf8");
  if (state === "NORMAL") return;
  const reasons = assessment.reasons.join(", ");
  const action = assessment.checkpointOnly
    ? "新規CIや大型取得を始めず、既知の状態・未確認事項・次の操作を緊急チェックポイントへ保存する。"
    : actions[state];
  const message = `Safe Landing ${state} [${assessment.landingMode}] (${reasons})。${action}`;
  if (event === "PreCompact" || event === "PostCompact") console.log(JSON.stringify({ systemMessage: message }));
  else console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: message } }));
}

// Advisory only. Never block a tool, write external state, or echo transcript data.
main().catch(() => {});
