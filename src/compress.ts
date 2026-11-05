import { createHash } from "node:crypto";

export function limit(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= 16) return value.slice(0, maxChars);
  return value.slice(0, maxChars - 13) + "…[truncated]";
}

export function evidenceId(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function importance(line: string, firstIndex: number): number {
  let score = firstIndex < 2 ? 12 : 0;
  if (/\b(root cause|caused by|fatal|panic|exception|error|failure|failed)\b|根本原因|致命|例外|失敗|エラー/i.test(line)) score += 200;
  else if (/\b(rejected|blocked|denied)\b|拒否|停止|重要/i.test(line)) score += 140;
  else if (/\bwarn(?:ing)?\b|警告/i.test(line)) score += 40;
  if (/(?:[\w.-]+[/\\])+[\w.-]+|[\w.-]+\.(?:ts|js|vue|astro|json|md)(?::\d+)?/i.test(line)) score += 25;
  return score;
}
function keepEnds(line: string, capacity: number): string {
  if (line.length <= capacity) return line;
  const marker = "…[middle omitted]…";
  if (capacity <= marker.length + 10) return limit(line, capacity);
  const available = capacity - marker.length;
  const head = Math.ceil(available * 0.55);
  return line.slice(0, head) + marker + line.slice(- (available - head));
}

/**
 * Diagnostic-first compression. Exact repeated lines are folded into ×N,
 * warnings rank below actual errors, and long lines keep both ends.
 * This remains a lossy projection: inspect the underlying evidence for review.
 */
export function compact(source: string, maxChars = 700): string {
  if (!Number.isInteger(maxChars) || maxChars < 40) throw new Error("compact budget must be at least 40");
  const lines = source.split(/\r?\n/);
  const found = new Map<string, { text:string; index:number; count:number; score:number }>();
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    const previous = found.get(text);
    if (previous) previous.count++;
    else found.set(text, {text, index:i, count:1, score:importance(text,i)});
  }
  const rows = [...found.values()];
  if (lines.length === rows.length && source.length <= maxChars) return source;
  for (const row of rows) row.score += Math.min(row.count - 1, 20) * 2;
  rows.sort((a,b) => b.score - a.score || a.index - b.index);
  const suffixReserve = 32;
  let used = 0, represented = 0;
  const chosen: Array<{index:number;value:string}> = [];
  const lineLimit = Math.max(40, Math.min(360, Math.floor(maxChars * 0.6)));
  for (const row of rows) {
    const prefix = row.count > 1 ? "[×" + row.count + "] " : "";
    const available = Math.min(lineLimit, maxChars - suffixReserve - used - 1);
    if (available < 25) continue;
    const formatted = prefix + keepEnds(row.text, available - prefix.length);
    if (used + formatted.length + 1 > maxChars - suffixReserve) continue;
    chosen.push({index:row.index,value:formatted});
    used += formatted.length + 1;
    represented += row.count;
  }
  chosen.sort((a,b)=>a.index-b.index);
  const omitted = Math.max(0, lines.length - represented);
  const suffix = omitted ? "\n[omitted " + omitted + " lines]" : "";
  return limit(chosen.map(x=>x.value).join("\n") + suffix, maxChars);
}
