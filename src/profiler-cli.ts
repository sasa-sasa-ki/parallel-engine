import { analyzeCodexLogs } from "./codex-usage.ts";
import { readFile } from "node:fs/promises";
import { profileChat } from "./chat-profiler.ts";
import { LocalStore } from "./store.ts";
import { formatTokenFooter, type CodexSnapshot } from "./token-profiler.ts";

async function main() {
  const [operation, ...paths] = process.argv.slice(2);
  if (operation === "chat" && paths.length === 1) {
    console.log(JSON.stringify(profileChat(JSON.parse(await readFile(paths[0], "utf8")))));
    return;
  }
  if (!paths.length || !["summary", "turns", "footer", "publish"].includes(operation)
    || (["footer", "publish"].includes(operation) && paths.length !== 1)) {
    throw new Error("usage: node src/profiler-cli.ts summary|turns <rollout files or directories> | footer|publish <one rollout> | chat <visible samples.json>");
  }
  const start = performance.now();
  const { sessions, ...totals } = await analyzeCodexLogs(paths);
  if (operation === "summary" || operation === "turns") {
    const counts = {
      sessions: sessions.length,
      requests: sessions.reduce((sum, session) => sum + session.requests, 0),
      duplicateSnapshots: sessions.reduce((sum, session) => sum + session.duplicates, 0),
      unanchoredSnapshots: sessions.reduce((sum, session) => sum + session.unanchored, 0),
      inconsistentSnapshots: sessions.reduce((sum, session) => sum + session.inconsistent, 0),
      corruptLines: sessions.reduce((sum, session) => sum + session.corruptLines, 0),
    };
    const result = { ...totals, ...counts, durationMs: Math.round(performance.now() - start) };
    console.log(JSON.stringify(operation === "summary" ? result : { ...result, detail: sessions }));
    return;
  }
  if (totals.files !== 1 || sessions.length !== 1) throw new Error("one unambiguous rollout is required");
  const turn = sessions[0].turns.findLast(item => item.completed);
  const last = turn?.lastRequest;
  const snapshot: CodexSnapshot | null = turn?.requests ? {
    source: "codex-completed-turn", coverage: "observed-only", recordedAt: new Date().toISOString(),
    usage: turn.observed, requests: turn.requests,
    lastRequestContextEstimatePct: last?.contextCurrent && last.contextWindow
      ? Math.round(1000 * last.delta.total_tokens / last.contextWindow) / 10 : null,
  } : null;
  if (operation === "footer") console.log(formatTokenFooter(snapshot));
  else {
    if (!snapshot) throw new Error("no completed turn with observable usage");
    await new LocalStore().publishTokenSnapshot(snapshot);
    console.log(JSON.stringify(snapshot));
  }
}

main().catch(error => {
  // Native filesystem errors routinely include private paths.
  console.error(error instanceof SyntaxError ? "invalid local JSON"
    : error?.code ? `token profiler could not read or write local data (${error.code})` : error.message);
  process.exitCode = 1;
});
