import { createHash } from "node:crypto";

export function limit(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= 16) return value.slice(0, maxChars);
  return value.slice(0, maxChars - 13) + "…[truncated]";
}

export function evidenceId(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

// Preserve high-signal diagnostics first; no LLM is required to shrink tool output.
export function compact(source: string, maxChars = 700): string {
  if (source.length <= maxChars) return source;
  const lines = source.split(/\r?\n/);
  const weighted = lines.map((text, index) => {
    const diagnostic = /error|fail|fatal|exception|warn|rejected|blocked|差分|失敗|原因|重要/i.test(text) ? 100 : 0;
    const location = /(?:[\w-]+\/)+[\w.-]+|[\w.-]+\.(?:ts|js|vue|astro|json|md)(?::\d+)?/i.test(text) ? 25 : 0;
    return { text, index, score: diagnostic + location + (index < 2 ? 10 : 0) };
  });
  weighted.sort((a,b) => b.score - a.score || a.index - b.index);
  const chosen: typeof weighted = [];
  let used = 0;
  for (const row of weighted) {
    if (chosen.length >= 15) break;
    const text = limit(row.text, Math.min(240, maxChars));
    if (used + text.length + 1 > maxChars - 35) continue;
    chosen.push({ ...row, text });
    used += text.length + 1;
  }
  chosen.sort((a,b) => a.index - b.index);
  const skipped = Math.max(0, lines.length - chosen.length);
  return limit(chosen.map(x => x.text).join("\n") + `\n[omitted ${skipped} lines]`, maxChars);
}
