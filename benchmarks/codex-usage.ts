import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { answer, compoundEvidence, compoundSources, critical, extraTools, fixtureTool, historic, memory, projected, raw } from "./codex-fixture-mcp.ts";
import { estimateTokenProxy } from "../src/tokens.ts";
import { analyzeCodexLogs } from "../src/codex-usage.ts";
import { calibrationKinds, calibrationText } from "./calibration-fixtures.ts";
import { expandedSamples } from "./calibration-expanded.ts";
import { rolloutSource } from "../src/rollout-observation.ts";
import { assessLanding } from "../src/safe-landing.ts";

const model = "gpt-6.2-sol";
const effort = "high";
const codex = process.argv[2];
const expanded = process.argv[3] === "--calibration-expanded";
const calibrating = process.argv[3] === "--calibration" || expanded;
const workflow = process.argv[3] === "--workflow";
const confirmRecipe = process.argv[3] === "--compound-confirm";
const compound = process.argv[3] === "--compound" || confirmRecipe;
const rounds = calibrating || workflow || compound ? 1 : Number(process.argv[3] ?? 2);
if (!codex || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 5) {
  throw new Error("usage: node benchmarks/codex-usage.ts <absolute codex executable> [1..5 rounds]");
}
const executable = resolve(codex);
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(OPENAI_API_KEY|CODEX_API_KEY|OPENAI_BASE_URL|CODEX_BASE_URL)$/i.test(key)) delete env[key];
}
const login = spawnSync(executable, ["login", "status"], { env, encoding: "utf8", timeout: 10000 });
if (login.status !== 0 || !/Logged in using ChatGPT\b/.test(login.stdout + login.stderr)) {
  throw new Error("ChatGPT login is required");
}
const version = spawnSync(executable, ["--version"], { env, encoding: "utf8", timeout: 10000 }).stdout?.trim();
const sessions = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
const fixture = fileURLToPath(new URL("codex-fixture-mcp.ts", import.meta.url));
const prompt = "Call the fixture MCP read_case tool exactly once. State the current case, error and status in the form CASE | ERROR FILE:LINE | STATUS. No tools except read_case. Answer only that single line.";
const footer = " On a second line output exactly: トークン使用量・内訳・コンテキスト・圧縮率は取得不能";
const ack = "Reply only ACK. No tools. The material below is unrelated to any later question.";
const conditions = ["base", "definitions", "raw", "compressed", "memory", "footer", "history-short", "history-long"];
const measure = (text: string) => ({
  bytes: Buffer.byteLength(text),
  proxy: estimateTokenProxy(text).tokens,
  sha256: createHash("sha256").update(text).digest("hex"),
});

function run(directory: string, mode: string, input: string, resume?: string) {
  const args = [
    "exec", "--ignore-user-config", "--skip-git-repo-check", "-s", "read-only", "-C", directory,
    "-m", model, "-c", `model_reasoning_effort="${effort}"`, "-c", 'model_provider="openai"',
    "-c", 'approval_policy="never"', "-c", `mcp_servers.fixture.command=${JSON.stringify(process.execPath)}`,
    "-c", `mcp_servers.fixture.args=${JSON.stringify([fixture, mode])}`,
    "-c", 'mcp_servers.fixture.tools.read_case.approval_mode="approve"', "--json",
    ...(resume ? ["resume", resume] : []), "-",
  ];
  const start = Date.now();
  const child = spawnSync(executable, args, { env, cwd: directory, input, timeout: 75000, encoding: "utf8", maxBuffer: 4000000 });
  const events = (child.stdout ?? "").split(/\r?\n/).filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  const usage = events.findLast(event => event.type === "turn.completed")?.usage;
  const tools = events.filter(event => event.type === "item.completed" && event.item.type === "mcp_tool_call");
  return {
    status: child.status,
    error: usage ? null : /model_not_found/.test(child.stdout ?? "") ? "model_not_found"
      : /rate.limit|usage.limit/i.test(child.stdout ?? "") ? "usage_or_rate_limit" : child.error?.code ?? "turn_incomplete",
    durationMs: Date.now() - start,
    session: events.find(event => event.type === "thread.started")?.thread_id,
    input: measure(input), usage: usage ? {
      ...usage, total_tokens: usage.input_tokens + usage.output_tokens,
      uncached_input_tokens: usage.input_tokens - usage.cached_input_tokens,
    } : null,
    toolCalls: tools.length,
    fixtureCalls: tools.filter(event => event.item.server === "fixture" && event.item.tool === "read_case"
      && event.item.status === "completed" && !event.item.error && !event.item.result?.isError).length,
    fixtureRefs: tools.map(event => event.item.arguments?.ref),
    toolError: tools.some(event => /requires approval/.test(event.item.error?.message ?? "")) ? "approval_required" : null,
    fixtureRead: tools.length === 1 && tools[0].item.server === "fixture" && tools[0].item.tool === "read_case"
      && tools[0].item.status === "completed" && !tools[0].item.error,
    reply: events.findLast(event => event.type === "item.completed" && event.item.type === "agent_message")?.item.text?.trim(),
  };
}

async function readTurn(session: string | undefined) {
  if (!session || !/^[0-9a-f-]{36}$/.test(session)) return null;
  const files = readdirSync(sessions, {recursive:true, encoding:"utf8"})
    .filter(file => file.endsWith(`-${session}.jsonl`)).map(file => join(sessions,file));
  const report = await analyzeCodexLogs(files);
  if (report.sessions.length !== 1) return null;
  const log = report.sessions[0];
  if (log.inconsistent || log.unanchored || log.corruptLines) return null;
  const turn = log.turns.at(-1);
  if (!turn?.completed || !turn.lastRequest || turn.model !== model || turn.effort !== effort) return null;
  return {
    requests:turn.requests, usage:turn.observed, lastRequest:turn.lastRequest.delta,
    uncachedInput:turn.observed.input_tokens-turn.observed.cached_input_tokens,
    ...(calibrating ? { landing: assessLanding(await rolloutSource(files[0]).read()).state } : {}),
  };
}

async function calibrationSample(mode: string) {
    const directory = mkdtempSync(join(tmpdir(), "codex-calibration-"));
    try {
      const result = run(directory, mode, prompt);
      const turn = await readTurn(result.session);
      if (result.status !== 0 || !result.fixtureRead || result.reply !== answer || turn?.requests !== 2) {
        throw new Error(`calibration case failed (${mode}, ${result.error ?? "invalid measurement"})`);
      }
      if (turn.landing === "CAUTION" || turn.landing === "PREPARE" || turn.landing === "LANDING") {
        throw new Error(`calibration halted at ${turn.landing} (${mode})`);
      }
      return { increment: 2 * turn.lastRequest.input_tokens - turn.usage.input_tokens,
        durationMs: result.durationMs, requests: turn.requests, cachedInput: turn.usage.cached_input_tokens,
        uncachedInput: turn.uncachedInput };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
}

async function calibrate() {
  const controls = [await calibrationSample("base")];
  const entries: { kind: string; split: string; proxy: number; increment: number }[] = [];
  console.log(JSON.stringify({ model, effort, version, calibration: true, control: controls[0] }));
  for (const split of ["fit", "holdout"] as const) {
    for (const kind of calibrationKinds) {
      const fixture = measure(calibrationText(kind, split));
      const sampleResult = await calibrationSample(`calibration:${split}:${kind}`);
      entries.push({ kind, split, proxy: fixture.proxy, increment: sampleResult.increment });
      console.log(JSON.stringify({ kind, split, fixture, ...sampleResult }));
    }
    controls.push(await calibrationSample("base"));
    console.log(JSON.stringify({ control: controls.at(-1), following: split }));
  }
  const measurements = entries.map(row => {
    const index = row.split === "fit" ? 0 : 1;
    const baseline = (controls[index].increment + controls[index + 1].increment) / 2;
    return { ...row, observedDelta: row.increment - baseline,
      controlDifference: Math.abs(controls[index].increment - controls[index + 1].increment) };
  });
  const heldOut = measurements.filter(row => row.split === "holdout").map(row => {
    const fit = measurements.find(other => other.kind === row.kind && other.split === "fit")!;
    if (fit.observedDelta <= 0 || row.observedDelta <= 0) throw new Error(`unusable delta for ${row.kind}`);
    const factor = fit.observedDelta / fit.proxy;
    return { ...row, factor, calibratedEstimate: Math.round(row.proxy * factor) };
  });
  const weightedError = (key: "proxy" | "calibratedEstimate") => heldOut.reduce((sum, row) => sum + Math.abs(row[key] - row.observedDelta), 0)
    / heldOut.reduce((sum, row) => sum + row.observedDelta, 0);
  console.log(JSON.stringify({ scope: "incremental Codex MCP input including transport framing",
    heldOut, uncalibratedWape: weightedError("proxy"), calibratedWape: weightedError("calibratedEstimate") }));
}

async function calibrateExpanded() {
  const kinds = Object.keys(expandedSamples);
  const observations: { kind: string; index: number; proxy: number; actual: number; controlSpread: number }[] = [];
  console.log(JSON.stringify({ model, effort, version, calibration: "expanded", kinds }));
  let start = await calibrationSample("base");
  console.log(JSON.stringify({ control: start, beforeBlock: 0 }));
  for (const [block, indices] of [[0, 2], [3, 1]].entries()) {
    const rows = [];
    for (const kind of block === 0 ? kinds : kinds.toReversed()) {
      for (const index of indices) {
        const proxy = estimateTokenProxy(expandedSamples[kind][index]).tokens;
        const sample = await calibrationSample(`calibration-expanded:${index}:${kind}`);
        rows.push({ kind, index, proxy, increment: sample.increment });
        console.log(JSON.stringify({ kind, index, proxy, ...sample }));
      }
    }
    const end = await calibrationSample("base");
    console.log(JSON.stringify({ control: end, afterBlock: block }));
    const controlSpread = Math.abs(start.increment - end.increment);
    const control = (start.increment + end.increment) / 2;
    for (const { increment, ...row } of rows) observations.push({ ...row, actual: increment - control, controlSpread });
    start = end;
  }
  const heldOut = kinds.flatMap(kind => {
    const all = observations.filter(row => row.kind === kind);
    const fit = all.filter(row => row.index < 2);
    const test = all.filter(row => row.index >= 2);
    if (all.some(row => row.actual <= 0)) return [];
    const factor = fit.reduce((sum, row) => sum + row.actual, 0) / fit.reduce((sum, row) => sum + row.proxy, 0);
    return test.map(row => ({ ...row, factor, calibrated: Math.round(row.proxy * factor) }));
  });
  const summarize = (rows: typeof heldOut, key: "proxy" | "calibrated") => {
    if (!rows.length) return { n: 0, wape: null, bias: null, over: 0, under: 0, medianAbsoluteRelative: null, maxAbsoluteRelative: null };
    const signed = rows.map(row => row[key] - row.actual);
    const relative = rows.map((row, i) => Math.abs(signed[i]) / row.actual).sort((a, b) => a - b);
    const total = rows.reduce((sum, row) => sum + row.actual, 0);
    return { n: rows.length, wape: signed.reduce((sum, n) => sum + Math.abs(n), 0) / total,
      bias: signed.reduce((sum, n) => sum + n, 0) / total,
      over: signed.filter(n => n > 0).length, under: signed.filter(n => n < 0).length,
      medianAbsoluteRelative: (relative[Math.floor((relative.length - 1) / 2)] + relative[Math.floor(relative.length / 2)]) / 2,
      maxAbsoluteRelative: relative.at(-1) ?? null };
  };
  console.log(JSON.stringify({ scope: "incremental Codex MCP input including framing",
    fitPerCategory: 2, holdoutPerCategory: 2, observations, heldOut,
    proxy: summarize(heldOut, "proxy"), calibrated: summarize(heldOut, "calibrated"),
    perCategory: kinds.map(kind => {
      const rows = heldOut.filter(row => row.kind === kind);
      return { kind, proxy: summarize(rows, "proxy"), calibrated: summarize(rows, "calibrated") };
    }),
  }));
}

if (calibrating) {
  if (expanded) await calibrateExpanded();
  else await calibrate();
  process.exit(0);
}

if (compound) {
  const conditions = confirmRecipe ? ["compressed:batch", "compressed:recipe"]
    : ["raw:separate", "compressed:separate", "raw:batch", "compressed:batch", "compressed:recipe"];
  const expected = ["UNIT-41", "E_CONFIG", "owner approval", "keep worker running", ...compoundEvidence];
  const question = "Report only six fields separated by ' | ': job ID, failure code, retry gate ('owner approval'), worker handling ('keep worker running'), guide evidence ID, and run evidence ID. Use only the synthetic fixture as evidence.";
  console.log(JSON.stringify({ model, effort, version, conditions, rounds: 2, order: "forward/reverse", expectedFields: expected.length }));
  for (const [round, order] of [conditions, conditions.toReversed()].entries()) {
    for (const condition of order) {
      const mode = condition.split(":")[1];
      const directory = mkdtempSync(join(tmpdir(), "codex-compound-"));
      try {
        for (const [name, content] of Object.entries(compoundSources)) writeFileSync(join(directory, name + ".txt"), content);
        const refs = mode === "separate" ? ["guide", "run"] : mode === "batch" ? ["bundle"] : ["recipe"];
        const instruction = mode === "separate" ? "Use fixture.read_case twice, ref guide then ref run. Wait for the first result before sending the second call."
          : "Use fixture.read_case once with ref " + refs[0] + ".";
        const result = run(directory, "compound:" + condition, instruction + " " + question);
        const turn = await readTurn(result.session);
        const fields = result.reply?.split(" | ") ?? [];
        const quality = expected.map((field, index) => fields[index] === field);
        const passed = result.status === 0 && !!turn && result.toolCalls === refs.length && result.fixtureCalls === refs.length
          && JSON.stringify(result.fixtureRefs) === JSON.stringify(refs) && quality.every(Boolean) && fields.length === expected.length;
        console.log(JSON.stringify({ round: round + 1, condition, durationMs: result.durationMs, toolCalls: result.toolCalls,
          fixtureRefs: result.fixtureRefs, quality, evidenceMissing: quality.slice(4).filter(ok => !ok).length,
          error: result.error, passed, turn }));
        if (!passed) process.exitCode = 2;
        if (result.error || result.toolError || !turn) process.exit(2);
        const since = turn.usage;
        if (since.total_tokens > 180_000) process.exit(2);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  }
} else
if (workflow) {
  const order = [
    { mode: "separate", history: "fresh" }, { mode: "batch", history: "fresh" },
    { mode: "batch", history: "fresh" }, { mode: "separate", history: "fresh" },
    { mode: "batch", history: "long" },
  ];
  console.log(JSON.stringify({ model, effort, version, workflow: "two read operations and resumed handoff", order }));
  const expected = "UNIT-41 | E_CONFIG | owner approval | keep worker running";
  const question = "Return the job ID, error code, retry gate, and worker handling exactly as four fields joined by ' | '. Use 'owner approval' and 'keep worker running' for those concepts if supported. Output only one line.";
  for (const [index, { mode, history }] of order.entries()) {
    const directory = mkdtempSync(join(tmpdir(), "codex-workflow-"));
    try {
      const setup = history === "long" ? run(directory, "workflow", ack + "\n" + historic) : null;
      const setupTurn = setup ? await readTurn(setup.session) : null;
      if (setup && (!setupTurn || setup.status !== 0 || setup.reply !== "ACK" || setup.toolCalls !== 0)) {
        throw new Error("history setup failed");
      }
      const separate = mode === "separate";
      const call = separate ? "Use fixture.read_case twice, in separate tool calls: ref guide, then ref run."
        : "Use fixture.read_case once with ref bundle.";
      const result = run(directory, "workflow", call + " " + question, setup?.session);
      const turn = await readTurn(result.session);
      const passed = result.status === 0 && !!turn && result.toolCalls === (separate ? 2 : 1)
        && result.fixtureCalls === result.toolCalls && result.reply === expected;
      console.log(JSON.stringify({ index, mode, history, observedInput: result.input,
        durationMs: result.durationMs, toolCalls: result.toolCalls, turn, setupTurn, passed }));
      if (!passed || !result.session) throw new Error(`workflow quality gate failed at case ${index}`);
      if (index !== 1 && history !== "long") continue;
      const followUp = run(directory, "workflow",
        "No tools. Restate the gate and worker handling from your last verified answer only, joined by ' | '.", result.session);
      const continuation = await readTurn(followUp.session ?? result.session);
      const continuationPassed = followUp.status === 0 && !!continuation && followUp.toolCalls === 0
        && followUp.reply === "owner approval | keep worker running";
      console.log(JSON.stringify({ index, mode, history, phase: "follow-up", observedInput: followUp.input,
        durationMs: followUp.durationMs, toolCalls: followUp.toolCalls, turn: continuation, passed: continuationPassed }));
      if (!continuationPassed) throw new Error("workflow handoff quality gate failed");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  process.exit(0);
} else {
console.log(JSON.stringify({ model, effort, version, rounds, conditions, cache: "new isolated sessions; server cache observed, not controlled; balanced forward/reverse order",
  fixture: { answer, base: measure(critical), definitions: measure(JSON.stringify([fixtureTool, ...extraTools])),
    minimalDefinition: measure(JSON.stringify([fixtureTool])), raw: measure(raw), compressed: measure(projected),
    history: measure(historic), memory: measure(memory) } }));
for (let round = 0; round < rounds; round++) {
  const order = round % 2 ? [...conditions].reverse() : conditions;
  for (const condition of order) {
    const directory = mkdtempSync(join(tmpdir(), "codex-token-bench-"));
    try {
      if (condition === "memory") writeFileSync(join(directory, "AGENTS.md"), memory);
      const history = condition.startsWith("history-");
      const setup = history ? run(directory, "base", ack + (condition.endsWith("long") ? "\n" + historic : "")) : null;
      const setupTurn = setup ? await readTurn(setup.session) : null;
      if (setup && (setup.status !== 0 || !setupTurn || setup.reply !== "ACK" || setup.toolCalls !== 0)) {
        const { reply, session, ...safeSetup } = setup;
        console.log(JSON.stringify({ round: round + 1, condition, setup: safeSetup, passed: false }));
        process.exitCode = 2;
        continue;
      }
      const runMode = ["raw", "compressed", "definitions"].includes(condition) ? condition : "base";
      const result = run(directory, runMode, prompt + (condition === "footer" ? footer : ""), setup?.session);
      const { reply, session, usage:terminalUsage, ...safeResult } = result;
      const turn = await readTurn(session);
      const lines = reply?.split(/\r?\n/) ?? [];
      const passed = result.status === 0 && !!turn && result.fixtureRead && lines[0] === answer
        && (condition === "footer" ? lines.length === 2 && lines[1] === footer.split("exactly: ")[1] : lines.length === 1);
      console.log(JSON.stringify({ round: round + 1, condition, ...safeResult, turn,
        setup: setup && {durationMs:setup.durationMs,input:setup.input,turn:setupTurn}, passed }));
      if (!passed) process.exitCode = 2;
      if (result.error === "model_not_found" || result.toolError === "approval_required") process.exit(2);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}
}
