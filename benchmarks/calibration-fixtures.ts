export const calibrationKinds = ["ja", "en", "mixed", "typescript-javascript", "json-mcp",
  "markdown", "ci-log", "history", "structured-memory"] as const;
type Kind = typeof calibrationKinds[number];

export function calibrationText(kind: Kind, split: "fit" | "holdout") {
  const fit = split === "fit";
  const rows: Record<Kind, (n: number) => string> = {
    ja: n => fit ? `手順${n}では終了した処理の状態を確認し、残りの作業をまとめます。`
      : `資料${n}の変更点を調べ、前回と同じ条件で結果が再現するか照合してください。`,
    en: n => fit ? `Run ${n}: The cutover is complete. Verify that the watcher sees subsequent changes.`
      : `Item ${n}: Each request has a deadline. Record the evidence before continuing processing.`,
    mixed: n => fit ? `CI run ${n} の status を確認し、pending の task ID を保存する。`
      : `手順 ${n}: failed jobs の retry 前に receipt と HEAD の一致を調べる。`,
    "typescript-javascript": n => fit ? `export function project${n}(rows: Row[]): Row[] { return rows.filter(row => row.id === ${n}); }`
      : `const cache_${n} = await readFile(path, "utf8").then(JSON.parse).catch(() => ({ entries: [] }));`,
    "json-mcp": n => JSON.stringify(fit ? { name: `read_${n}`, inputSchema: { type: "object", required: ["ref"] } }
      : { method: "tools/call", params: { name: `file_${n}`, arguments: { offset: n, count: 250 } } }),
    markdown: n => fit ? `### Release ${n}\n- **状態**: 検証済み\n- [仕様](docs/release-${n}.md)`
      : `| ${n} | patch | compatibility preserved |\n> Keep the original source link.`,
    "ci-log": n => fit ? `2026-11-24T12:10:20.123Z [INFO] build/test-${n} completed in 231 ms (exitCode=0)`
      : `WARN src/component-${n}.ts:${n}:17 Conflict in test runner; retry skipped (job=unit-${n})`,
    history: n => fit ? `User ${n}: 今回の検証範囲を教えてください。\nAssistant ${n}: 過去のテストは正常終了です。`
      : `利用者 ${n}: Please report just the current decision.\n回答 ${n}: 次回の再開点を保存しました。`,
    "structured-memory": n => fit ? `- id: record-${n}\n  state: active\n  nextSafeAction: 署名済みの記録を確認する`
      : `- ref: docs/session-${n}.md\n  authority: canonical\n  decision: 監査の前に更新時点を照合する`,
  };
  return Array.from({ length: kind === "history" ? 70 : fit ? 22 : 29 }, (_, i) => rows[kind](i + (fit ? 1 : 51))).join("\n");
}
