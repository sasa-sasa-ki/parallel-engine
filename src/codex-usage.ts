import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

const fields = ["input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"] as const;
export type Usage = Record<(typeof fields)[number], number>;
const zero = (): Usage => ({
  input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0,
});
export function readUsage(value: unknown): Usage | null {
  if (!value || typeof value !== "object") return null;
  const usage = Object.fromEntries(fields.map(key => [key, (value as Partial<Usage>)[key]])) as Usage;
  if (fields.some(key => !Number.isSafeInteger(usage[key]) || usage[key] < 0)) return null;
  if (usage.cached_input_tokens > usage.input_tokens || usage.reasoning_output_tokens > usage.output_tokens
    || usage.total_tokens !== usage.input_tokens + usage.output_tokens) return null;
  return usage;
}
const equal = (left: Usage, right: Usage) => fields.every(key => left[key] === right[key]);
function add(target: Usage, next: Usage) {
  for (const key of fields) {
    const value = target[key] + next[key];
    if (!Number.isSafeInteger(value)) throw new Error("Codex usage exceeds safe integer precision");
    target[key] = value;
  }
}

type Request = { delta: Usage; contextWindow: number | null; contextCurrent: boolean };
type Turn = {
  model: string | null; effort: string | null; completed: boolean; durationMs: number | null;
  observed: Usage; requests: number; lastRequest: Request | null;
};
type Session = {
  cumulative: Usage | null; observed: Usage; requests: number; turns: Turn[];
  duplicates: number; unanchored: number; inconsistent: number; corruptLines: number;
};
type Parsed = Session & { id: string | null; snapshots: string[] };
const newTurn = (): Turn => ({
  model: null, effort: null, completed: false, durationMs: null, observed: zero(), requests: 0, lastRequest: null,
});
const label = (value: unknown) => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(value) ? value : null;
const positive = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

async function parseLog(path: string): Promise<Parsed> {
  const result: Parsed = {
    id: null, snapshots: [], cumulative: null, observed: zero(), requests: 0, turns: [],
    duplicates: 0, unanchored: 0, inconsistent: 0, corruptLines: 0,
  };
  const turns = new Map<string, Turn>();
  let current: Turn | undefined;
  const select = (id: unknown) => {
    if (typeof id !== "string" || !id) return current ??= newTurn();
    let turn = turns.get(id);
    if (!turn) {
      turn = newTurn();
      turns.set(id, turn);
    }
    return current = turn;
  };
  const unassigned = newTurn();
  const input = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let invalidated = false;
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { result.corruptLines++; continue; }
      const payload = row?.payload;
      if (!payload || typeof payload !== "object") continue;
      if (row.type === "session_meta") {
        const id = label(payload.id ?? payload.session_id);
        if (result.id && id && id !== result.id) throw new Error("multiple session IDs in one Codex rollout");
        result.id ??= id;
      } else if (row.type === "turn_context") {
        const turn = select(payload.turn_id);
        turn.model = label(payload.model);
        turn.effort = label(payload.effort);
      } else if (row.type === "compacted" || row.type === "event_msg" && payload.type === "context_compacted") {
        invalidated = true;
        if (current?.lastRequest) current.lastRequest.contextCurrent = false;
      } else if (row.type === "event_msg" && payload.type === "task_started") {
        select(payload.turn_id);
      } else if (row.type === "event_msg" && payload.type === "task_complete") {
        const turn = select(payload.turn_id);
        turn.completed = true;
        turn.durationMs = positive(payload.duration_ms) ?? (payload.duration_ms === 0 ? 0 : null);
        current = undefined;
      } else if (row.type === "event_msg" && payload.type === "token_count" && payload.info != null) {
        const info = payload.info;
        const total = readUsage(info.total_token_usage);
        const previous = result.cumulative;
        if (!total) { result.inconsistent++; continue; }
        if (previous && equal(total, previous)) { result.duplicates++; continue; }
        if (previous && fields.some(key => total[key] < previous[key])) { result.inconsistent++; continue; }
        const last = readUsage(info.last_token_usage);
        const delta = readUsage(Object.fromEntries(fields.map(key => [key, total[key] - (previous?.[key] ?? 0)])));
        const attributed = delta && last && equal(delta, last);
        result.cumulative = total;
        result.snapshots.push(JSON.stringify(total));
        if (!attributed || delta.total_tokens === 0) {
          if (!previous) result.unanchored++;
          else result.inconsistent++;
          if (current?.lastRequest) current.lastRequest.contextCurrent = false;
          continue;
        }
        const turn = current ?? unassigned;
        const contextWindow = positive(info.model_context_window);
        turn.lastRequest = { delta, contextWindow, contextCurrent: !invalidated || contextWindow !== null };
        invalidated = false;
        turn.requests++;
        result.requests++;
        add(turn.observed, delta);
        add(result.observed, delta);
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
  result.turns = [...turns.values()];
  if (unassigned.requests) result.turns.unshift(unassigned);
  if (current && !result.turns.includes(current)) result.turns.push(current);
  return result;
}

async function logPaths(path: string): Promise<string[]> {
  if (!(await stat(path)).isDirectory()) return [path];
  const entries = await readdir(path, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) files.push(...await logPaths(child));
    else if (entry.isFile() && /^rollout-.*\.jsonl$/i.test(entry.name)) files.push(child);
  }
  return files;
}

/** Counters only. Paths, session IDs, prompts, tool output and rate-limit events stay local. */
export async function analyzeCodexLogs(paths: string[]) {
  const files = new Set<string>();
  for (const path of paths) {
    for (const log of await logPaths(await realpath(path))) files.add(await realpath(log));
  }
  const bySession = new Map<string, Parsed>();
  const conflicts = new Set<string>();
  let duplicateFiles = 0;
  for (const file of files) {
    const parsed = await parseLog(file);
    const key = parsed.id ? "id:" + parsed.id : "file:" + file;
    const other = bySession.get(key);
    if (!other) {
      bySession.set(key, parsed);
      continue;
    }
    duplicateFiles++;
    const [short, long] = parsed.snapshots.length < other.snapshots.length ? [parsed, other] : [other, parsed];
    if (!short.snapshots.every((value, index) => value === long.snapshots[index])) conflicts.add(key);
    else if (short.snapshots.length !== long.snapshots.length || parsed.turns.filter(turn => turn.completed).length
      >= other.turns.filter(turn => turn.completed).length) bySession.set(key, long);
  }
  const sessions: Session[] = [];
  const cumulative = zero();
  const observed = zero();
  for (const [key, parsed] of bySession) {
    if (conflicts.has(key)) continue;
    const { id, snapshots, ...session } = parsed;
    sessions.push(session);
    if (session.cumulative) add(cumulative, session.cumulative);
    add(observed, session.observed);
  }
  return {
    source: "codex-rollout" as const, files: files.size, duplicateFiles, conflictingSessions: conflicts.size,
    sessionsWithoutUsage: sessions.filter(session => !session.cumulative).length,
    sessions, cumulative, observed,
  };
}
