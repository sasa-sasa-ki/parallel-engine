import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { isAbsolute } from "node:path";
import { observeAccountActivity, observeAppServer, record, type UsageSource } from "./usage-observation.ts";
import { goalObservation } from "./context-lifecycle.ts";

export function appServerUsageSource(executable: string): UsageSource {
  return { read: async () => {
    const { reply, observedAt } = await readAppServer(executable, "account/rateLimits/read");
    return observeAppServer(reply, observedAt);
  } };
}

export async function readAccountActivity(executable: string) {
  const { reply, observedAt } = await readAppServer(executable, "account/usage/read");
  const activity = observeAccountActivity(reply, observedAt);
  if (!activity) throw new Error("Codex account activity response unavailable");
  return activity;
}

/** Local stdio, existing Codex login, one read request and no model turn. */
export async function readThreadGoal(executable: string, threadId: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(threadId)) throw new Error("invalid thread ID");
  const { reply, observedAt } = await readAppServer(executable, "thread/goal/get", { threadId });
  return goalObservation(reply, threadId, observedAt);
}

function readAppServer(executable: string, method: "account/rateLimits/read" | "account/usage/read" | "thread/goal/get",
  params?: { threadId: string }) {
  if (!isAbsolute(executable)) throw new Error("Codex executable requires an absolute path");
  return new Promise<{ reply: Record<string, unknown>; observedAt: string }>((resolve, reject) => {
    const child = spawn(executable, ["app-server", "--stdio"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => fail(), 10_000);
    let finished = false;
    const close = () => {
      finished = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
    };
    const fail = (message = "Codex App Server read unavailable") => {
      if (finished) return;
      close();
      reject(new Error(message));
    };
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
    child.on("error", () => fail());
    child.stdin.on("error", () => fail());
    child.on("exit", () => fail());
    lines.on("line", line => {
      let row: Record<string, unknown>;
      try { row = record(JSON.parse(line)); } catch { return; }
      if (row.id === 1 && row.result) {
        send({ method: "initialized" });
        send({ id: 2, method, params });
      } else if (row.id === 2 && row.result) {
        resolve({ reply: row, observedAt: new Date().toISOString() });
        close();
      } else if ((row.id === 1 || row.id === 2) && row.error) {
        const code = record(row.error).code;
        fail(Number.isSafeInteger(code) ? `Codex App Server RPC error (${code})` : undefined);
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "safe-landing", version: "1" } } });
  });
}
