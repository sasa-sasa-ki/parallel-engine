import { spawn, spawnSync, execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { saveCheckpoint, resumeCheckpoint } from "../src/landing-checkpoint.ts";
import { LocalStore } from "../src/store.ts";

const executable = process.argv[2];
if (!executable || !isAbsolute(executable)) throw new Error("provide the absolute ChatGPT-authenticated Codex executable");
const model = "gpt-6.2-sol";
const effort = "high";
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(OPENAI_API_KEY|CODEX_API_KEY|OPENAI_BASE_URL|CODEX_BASE_URL)$/i.test(key)) delete env[key];
}
const login = spawnSync(executable, ["login", "status"], { env, encoding: "utf8", timeout: 10000 });
if (login.status !== 0 || !/Logged in using ChatGPT\b/.test(login.stdout + login.stderr)) throw new Error("ChatGPT login required");
const root = await mkdtemp(join(tmpdir(), "context-lifecycle-"));
const child = spawn(executable, ["app-server", "--stdio"], { env, cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
const closed = once(child, "close").catch(() => []);
const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
type Message = { id?: number; method?: string; result?: any; params?: any; error?: { code: number } };
const events: Message[] = [];
const waiters = new Set<() => void>();
let sequence = 0;
let exited = false;
child.on("error", () => { exited = true; for (const wake of waiters) wake(); });
child.on("exit", () => { exited = true; for (const wake of waiters) wake(); });
child.stdin.on("error", () => { exited = true; for (const wake of waiters) wake(); });
reader.on("line", line => {
  try {
    events.push(JSON.parse(line));
    for (const wake of waiters) wake();
  } catch { /* JSONL may include service diagnostics. */ }
});
function waitFor(start: number, match: (row: Message) => boolean, label: string) {
  return new Promise<Message>((accept, reject) => {
    const timeout = setTimeout(() => finish(undefined, new Error(label + " timed out")), 55_000);
    const finish = (row?: Message, error?: Error) => {
      clearTimeout(timeout);
      waiters.delete(wake);
      if (row) accept(row);
      else reject(error);
    };
    const wake = () => {
      const found = events.slice(start).find(match);
      if (found) finish(found);
      else if (exited) finish(undefined, new Error("App Server exited during " + label));
    };
    waiters.add(wake);
    wake();
  });
}
const send = (row: object) => child.stdin.write(JSON.stringify(row) + "\n");
async function call(method: string, params?: object) {
  const id = ++sequence;
  const start = events.length;
  send({ id, method, params });
  const reply = await waitFor(start, row => row.id === id, method);
  if (reply.error) throw new Error(method + " RPC error " + reply.error.code);
  return reply.result;
}
async function startThread(ephemeral = true) {
  const result = await call("thread/start", { model, modelProvider: "openai", approvalPolicy: "never",
    cwd: root, sandbox: "read-only", ephemeral,
    config: { model_auto_compact_token_limit: 180000, tool_output_token_limit: 2400 } });
  return result.thread.id as string;
}
const started = performance.now();
const fact = "ORBIT-42 | owner approval | keep worker running | evidence E7";
const history = Array.from({ length: 180 }, (_, i) => "Archived simulation row " + i + ": previous experiments completed. No current case facts here.").join("\n");
const textInput = (text: string) => [{ type: "text", text }];
async function turn(threadId: string, text: string) {
  const index = events.length;
  const begin = performance.now();
  const result = await call("turn/start", { threadId, model, effort, input: textInput(text) });
  return collect(index, threadId, result.turn.id, begin);
}
async function collect(index: number, threadId: string, turnId: string | undefined, begin: number) {
  const done = await waitFor(index, row => row.method === "turn/completed" && row.params.threadId === threadId
    && (!turnId || row.params.turn.id === turnId), "synthetic turn completion");
  const id = done.params.turn.id;
  const rows = events.slice(index).filter(row => row.params?.threadId === threadId && row.params?.turnId === id);
  const texts = rows.filter(row => row.method === "item/completed" && row.params.item.type === "agentMessage")
    .map(row => row.params.item.text as string);
  const usage = rows.filter(row => row.method === "thread/tokenUsage/updated").map(row => row.params.tokenUsage);
  return { status: done.params.turn.status, reply: texts.at(-1), usage: usage.at(-1) ?? null,
    usageUpdates: usage.length, sawCompaction: rows.some(row => row.method === "thread/compacted" || row.params.item?.type === "contextCompaction"),
    durationMs: Math.round(performance.now() - begin) };
}
const safe = ({ reply, ...row }: Awaited<ReturnType<typeof turn>>) => row;

try {
  await call("initialize", { clientInfo: { name: "context-lifecycle-benchmark", version: "1" } });
  send({ method: "initialized" });
  console.log(JSON.stringify({ model, effort, version: execFileSync(executable, ["--version"], { env, encoding: "utf8" }).trim(),
    order: ["continue", "compact", "new-session"], initializationMs: Math.round(performance.now() - started) }));
  execFileSync("git", ["init", "-q", root]);
  await writeFile(join(root, "case.txt"), fact);
  execFileSync("git", ["-C", root, "add", "case.txt"]);
  execFileSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Synthetic fixture"]);
  const store = new LocalStore(join(root, ".git", "synthetic-checkpoints"));

  if (process.argv.includes("--goal-only")) {
    const threadId = await startThread(false);
    const initial = await call("thread/goal/get", { threadId });
    if (initial.goal !== null || typeof threadId !== "string") throw new Error("synthetic thread already has a goal");
    const index = events.length;
    const set = await call("thread/goal/set", {
      threadId, objective: "Synthetic budget observation", status: "paused", tokenBudget: 10000, origin: "user",
    });
    const read = await call("thread/goal/get", { threadId });
    const updated = await waitFor(index, row => row.method === "thread/goal/updated" && row.params.threadId === threadId, "goal notification");
    const brief = (g: { status: string; tokenBudget: number; tokensUsed: number }) =>
      ({ status: g.status, tokenBudget: g.tokenBudget, tokensUsed: g.tokensUsed });
    console.log(JSON.stringify({ goal: { initial: null, set: brief(set.goal), read: brief(read.goal), updated: brief(updated.params.goal) } }));
  } else
  for (const mode of ["continue", "compact", "new-session"]) {
    let threadId = await startThread();
    const settings = await call("config/read", { includeLayers: false, cwd: root });
    if (mode === "continue") console.log(JSON.stringify({ installedConfigFields: {
      autoCompact: Object.hasOwn(settings.config, "model_auto_compact_token_limit"),
      toolOutputLimit: Object.hasOwn(settings.config, "tool_output_token_limit"),
    }, appliedThreadOverrides: { autoCompact: 180000, toolOutputLimit: 2400 } }));
    const setup = await turn(threadId, "Read the current case facts, keep them available, and reply only ACK. Use no tools.\n" + fact + "\n" + history);
    if (setup.reply !== "ACK" || setup.status !== "completed") throw new Error("synthetic setup failed");
    let transition = null, checkpointMs = 0, handoffBytes = 0;
    let prefix = "";
    if (mode === "compact") {
      const index = events.length;
      const begin = performance.now();
      await call("thread/compact/start", { threadId });
      transition = await collect(index, threadId, undefined, begin);
    } else if (mode === "new-session") {
      const begin = performance.now();
      const checkpoint = await saveCheckpoint(root, store, "fixture", {
        goal: "Retain the synthetic case", constraints: ["Use the retained facts"], completed: [fact],
        current: "Synthetic case reviewed", pending: [], unverified: [], references: ["case.txt"], pullRequests: [],
        ci: [], externalTasks: [], nextSafeAction: "Restate retained facts",
      });
      const resumed = await resumeCheckpoint(root, store, "fixture");
      if (resumed.needsReconciliation || resumed.recordedAt !== checkpoint.recordedAt) throw new Error("checkpoint readback failed");
      threadId = await startThread();
      prefix = "Retained checkpoint: " + resumed.handoff.completed[0] + "\n";
      checkpointMs = Math.round(performance.now() - begin);
      handoffBytes = Buffer.byteLength(prefix);
    }
    const follow = await turn(threadId, prefix + "Reply with the exact current case facts as the retained four fields separated by ' | '. No tools.");
    const passed = follow.status === "completed" && follow.reply?.trim() === fact;
    console.log(JSON.stringify({ mode, setup: safe(setup), transition: transition && safe(transition), checkpointMs, handoffBytes,
      follow: safe(follow), passed }));
    if (!passed || !follow.usage) process.exitCode = 2;
  }
} finally {
  reader.close();
  child.stdin.end();
  child.kill();
  await closed;
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
}
