import { readUsage, type Usage } from "./codex-usage.ts";
import { estimateTokenProxy } from "./tokens.ts";

export function measureText(text: string) {
  return { bytes: Buffer.byteLength(text), ...estimateTokenProxy(text) };
}

export function compressionMetrics(original: ReturnType<typeof measureText>, returned: ReturnType<typeof measureText>) {
  return {
    method: original.method,
    originalTokens: original.tokens,
    returnedTokens: returned.tokens,
    savingPct: original.tokens ? Math.round(1000 * (1 - returned.tokens / original.tokens)) / 10 : null,
  };
}

export type CodexSnapshot = {
  source: "codex-completed-turn";
  recordedAt: string;
  usage: Usage;
  requests: number;
  coverage: "observed-only";
  lastRequestContextEstimatePct: number | null;
};
export function validateSnapshot(value: unknown): CodexSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const snapshot = value as Partial<CodexSnapshot>;
  const usage = readUsage(snapshot.usage);
  const context = snapshot.lastRequestContextEstimatePct;
  const requests = snapshot.requests;
  const recordedAt = snapshot.recordedAt;
  if (snapshot.source !== "codex-completed-turn" || !usage || snapshot.coverage !== "observed-only"
    || typeof requests !== "number" || !Number.isSafeInteger(requests) || requests < 1
    || typeof recordedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(recordedAt)
    || !Number.isFinite(Date.parse(recordedAt))
    || (context !== null && (typeof context !== "number" || !Number.isFinite(context) || context < 0))) return null;
  return { source: snapshot.source, recordedAt, requests, coverage: snapshot.coverage, usage, lastRequestContextEstimatePct: context };
}

export function formatTokenFooter(snapshot: CodexSnapshot | null, compression?: ReturnType<typeof compressionMetrics>) {
  const usage = snapshot?.usage;
  const context = snapshot?.lastRequestContextEstimatePct;
  const saving = compression?.savingPct;
  const detail = usage ?
    `直近完了Codexターンの観測分 ${usage.total_tokens}（入力 ${usage.input_tokens}、キャッシュ済み入力 ${usage.cached_input_tokens}、出力 ${usage.output_tokens}、うち内部推論 ${usage.reasoning_output_tokens}）` :
    "使用量・内訳 取得不能";
  return `トークン | ${detail} | コンテキスト使用率 ${context == null ? "取得不能" : context + "%（直近リクエストの推定）"} | 圧縮率 ${saving == null ? "取得不能" : saving + "%（対象本文の推定）"}`;
}
