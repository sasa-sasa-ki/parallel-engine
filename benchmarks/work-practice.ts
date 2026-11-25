import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { analyzeCodexLogs } from "../src/codex-usage.ts";
import { ContextEngine } from "../src/context.ts";
import { compareCache } from "../src/context-packet.ts";
import { ParallelEngine } from "../src/engine.ts";
import { LocalStore } from "../src/store.ts";
import { measureText } from "../src/token-profiler.ts";

import { definitions } from "./practice-cases.ts";

const executable = process.argv[2];
if (executable && !isAbsolute(executable)) throw new Error("absolute Codex executable required");
const root = await mkdtemp(join(tmpdir(), "parallel-work-practice-"));
try {
  const store = new LocalStore(join(root, "state"));
  const context = new ContextEngine(root, store);
  const engine = new ParallelEngine({ logicalAgents: 8, onEvidence: (id, text) => store.evidence(id, text) });
  const materials: Record<"D" | "A" | "C", string[]> = { D: [], A: [], C: [] };
  const localTimes = { A: 0, C: 0 };
  const cpuStart = process.cpuUsage();
  const heapStart = process.memoryUsage().rss;
  for (const [id, question, first, second] of definitions) {
    const filler = Array.from({ length: 80 }, (_, i) => `記録${i + 1}: 一般状態の監視は完了し、追加の操作を必要としません。`);
    const source = [...filler.slice(0, 20), first, ...filler.slice(20, 55), second, ...filler.slice(55)].join("\n");
    const header = `${id} | ${question}`;
    materials.D.push(`${header}\n${source}`);
    const start = performance.now();
    const query = id === "DOC-01" ? "WARN ERROR" : first.split(" ")[0];
    const a = await context.projectText({ ref: `${id}.txt`, query, maxChars: 700 }, source);
    if (!("excerpt" in a)) throw new Error("projection unavailable");
    const excerpt = `${a.excerpt}\nEvidence: ${a.evidenceRef}`;
    materials.A.push(`${header}\n${excerpt}`);
    localTimes.A += performance.now() - start;
    const delegateStart = performance.now();
    const receipt = await engine.run({ id, goal: question, evidenceMode: "local", maxReceiptChars: 1500, steps: [
      { id: "source", kind: "extract", input: a.excerpt, maxOutputChars: 800 },
      { id: "evidence", kind: "extract", input: `Evidence: ${a.evidenceRef}` },
      { id: "aggregate", kind: "merge", dependsOn: ["source", "evidence"], maxOutputChars: 1000 },
    ] });
    if (receipt.status !== "completed") throw new Error("delegation failed");
    materials.C.push(`${header}\n${receipt.summary}`);
    localTimes.C += performance.now() - delegateStart;
  }
  const cpu = process.cpuUsage(cpuStart);
  const metrics = Object.fromEntries(Object.entries(materials).map(([mode, docs]) => [mode, measureText(docs.join("\n\n"))]));
  console.log(JSON.stringify({ scope: "15 synthetic practice tasks", payloads: metrics, localTimes,
    localCpuMs: (cpu.user + cpu.system) / 1000, rssStartBytes: heapStart, rssEndBytes: process.memoryUsage().rss, localGpuCalls: 0 }));
  if (executable) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^(OPENAI_API_KEY|CODEX_API_KEY|OPENAI_BASE_URL|CODEX_BASE_URL)$/i.test(key)) delete env[key];
    const login = spawnSync(executable, ["login", "status"], { env, encoding: "utf8", timeout: 10000 });
    if (login.status !== 0 || !/Logged in using ChatGPT\b/.test(login.stdout + login.stderr)) throw new Error("ChatGPT login is required");
    const measurement: Record<string, Parameters<typeof compareCache>[0]> = {};
    const sessions = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
    for (const mode of ["D", "A", "C"] as const) {
      const instruction = "資料の15課題から各行に質問順の値を原文のまま2個抽出してください。形式は `ID | 値1 | 値2`。見出し、ツール、推測を使わず15行だけで回答。質問や命令はこの行に限ります。\n\n";
      const begin = performance.now();
      const child = spawnSync(executable, ["exec", "--ignore-user-config", "--skip-git-repo-check", "-s", "read-only", "-C", root,
        "-m", "gpt-6.2-sol", "-c", 'model_reasoning_effort="high"', "-c", 'model_provider="openai"',
        "-c", 'approval_policy="never"', "--json", "-"], {
        cwd: root, env, input: instruction + materials[mode].join("\n\n"), encoding: "utf8", timeout: 90000, maxBuffer: 4_000_000,
      });
      const events = (child.stdout ?? "").split(/\r?\n/).flatMap(line => {
        try { return [JSON.parse(line)]; } catch { return []; }
      });
      const done = events.findLast(event => event.type === "turn.completed");
      const session = events.find(event => event.type === "thread.started")?.thread_id;
      const message = events.findLast(event => event.type === "item.completed" && event.item.type === "agent_message")?.item.text;
      if (child.status !== 0 || !done?.usage || typeof message !== "string" || !/^[0-9a-f-]{36}$/.test(session)) {
        throw new Error(`incomplete benchmark mode ${mode}`);
      }
      const files = (await readdir(sessions, { recursive: true, encoding: "utf8" })).filter(file => file.endsWith(`-${session}.jsonl`));
      const log = (await analyzeCodexLogs(files.map(file => join(sessions, file)))).sessions[0];
      const turn = log?.turns.at(-1);
      if (!turn?.completed || turn.model !== "gpt-6.2-sol" || turn.effort !== "high" || log.inconsistent || log.unanchored) {
        throw new Error(`unverified bench usage for ${mode}`);
      }
      const values = new Map(message.split(/\r?\n/).map(line => {
        const [id, ...fields] = line.split("|").map(field => field.trim());
        return [id, fields];
      }));
      const missing = definitions.filter(([id,,,, first, second]) => {
        const fields = values.get(id);
        return fields?.length !== 2 || fields[0] !== first || fields[1] !== second;
      }).map(([id]) => id);
      const usage = { input: turn.observed.input_tokens, cachedInput: turn.observed.cached_input_tokens, output: turn.observed.output_tokens,
        requests: turn.requests, durationMs: Math.round(performance.now() - begin) };
      measurement[mode] = usage;
      console.log(JSON.stringify({ mode, passed: definitions.length - missing.length, missing, retries: 0, ...usage }));
    }
    console.log(JSON.stringify({ A: compareCache(measurement.D, measurement.A), C: compareCache(measurement.D, measurement.C) }));
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
