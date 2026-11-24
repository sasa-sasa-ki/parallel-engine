import { analyzeCodexLogs } from "./codex-usage.ts";
import { readFile, stat } from "node:fs/promises";
import { profileChat } from "./chat-profiler.ts";
import { LocalStore } from "./store.ts";
import { formatTokenFooter, type CodexSnapshot } from "./token-profiler.ts";
import { rolloutSource, rolloutThreadId } from "./rollout-observation.ts";
import { publishedObservation } from "./published-observation.ts";
import { resumeCheckpoint } from "./landing-checkpoint.ts";
import { assessLanding } from "./safe-landing.ts";
import { evidenceId } from "./compress.ts";

async function main() {
  const [operation, ...paths] = process.argv.slice(2);
  if (operation === "chat" && paths.length === 1) {
    console.log(JSON.stringify(profileChat(JSON.parse(await readFile(paths[0], "utf8")))));
    return;
  }
  if (operation === "publish-status") {
    const [rollout, ...options] = paths;
    const benchmarkFile = options[0] && options[0] !== "--checkpoint" ? options.shift() : undefined;
    if (!rollout || (options.length && (options.length !== 2 || options[0] !== "--checkpoint"))) {
      throw new Error("publish-status requires one rollout, optional benchmark and optional --checkpoint ID");
    }
    if (!(await stat(rollout)).isFile()) throw new Error("one selected rollout file is required");
    const benchmark = benchmarkFile && JSON.parse(await readFile(benchmarkFile, "utf8"));
    const report = await analyzeCodexLogs([rollout]);
    const usage = await rolloutSource(rollout).read();
    const threadId = await rolloutThreadId(rollout);
    if (!threadId) throw new Error("selected Codex session is unavailable");
    if (report.sessions.length !== 1 || !report.sessions[0].cumulative) throw new Error("recorded Codex usage is unavailable");
    const store = new LocalStore();
    const checkpoint = options.length ? await resumeCheckpoint(process.cwd(), store, options[1]) : null;
    if (checkpoint?.gitNeedsReview) throw new Error("checkpoint Git state requires review");
    const now = Date.now();
    const assessment = assessLanding(usage, null, undefined, now);
    if (!assessment.shortTerm && !assessment.longTerm && !assessment.context) throw new Error("no fresh observation to publish");
    const safe = publishedObservation({
      schema: "parallel-engine.published-observation/v1", recordedAt: new Date(now).toISOString(), usage,
      expiresAt: new Date(now + 5 * 60_000).toISOString(), sessionRef: evidenceId(threadId),
      session: { observedAt: usage.sessionTokens?.observedAt, cumulative: report.cumulative,
        observed: report.observed, requests: report.sessions[0].requests },
      benchmark, checkpointedAt: checkpoint?.recordedAt,
    });
    if (!safe?.session || report.cumulative.total_tokens !== usage.sessionTokens?.value) {
      throw new Error("session changed during publication; retry with a stable observation");
    }
    if (benchmarkFile && !safe.benchmark) throw new Error("invalid benchmark summary");
    if (checkpoint && !safe.checkpointedAt) throw new Error("checkpoint does not cover the selected observation time");
    await store.publishObservation(safe);
    console.log(JSON.stringify({ published: true, recordedAt: safe.recordedAt, expiresAt: safe.expiresAt, sessionRef: safe.sessionRef }));
    return;
  }
  if (!paths.length || !["summary", "turns", "footer", "publish"].includes(operation)
    || (["footer", "publish"].includes(operation) && paths.length !== 1)) {
    throw new Error("usage: node src/profiler-cli.ts summary|turns <rollout files or directories> | footer|publish <one rollout> | publish-status <one rollout> [benchmark.json] [--checkpoint ID] | chat <visible samples.json>");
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
