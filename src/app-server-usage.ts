import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { isAbsolute } from "node:path";
import { observeAppServer, record, type UsageSource } from "./usage-observation.ts";

/** Local stdio, existing Codex login, one documented read request and no model turn. */
export function appServerUsageSource(executable: string): UsageSource {
  if (!isAbsolute(executable)) throw new Error("Codex executable requires an absolute path");
  return { read: () => new Promise((resolve, reject) => {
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
    const fail = () => {
      if (finished) return;
      close();
      reject(new Error("Codex rate-limit read unavailable"));
    };
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.on("exit", fail);
    lines.on("line", line => {
      let row: Record<string, unknown>;
      try { row = record(JSON.parse(line)); } catch { return; }
      if (row.id === 1 && row.result) {
        send({ method: "initialized" });
        send({ id: 2, method: "account/rateLimits/read" });
      } else if (row.id === 2 && row.result) {
        resolve(observeAppServer(row, new Date().toISOString()));
        close();
      } else if ((row.id === 1 || row.id === 2) && row.error) fail();
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "safe-landing", version: "1" } } });
  }) };
}
