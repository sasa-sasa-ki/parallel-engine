// Each category has two fit documents followed by two independent holdout documents.
// All contents are synthetic. Keep this order fixed when comparing revisions.
export const expandedSamples: Record<string, readonly string[]> = {
  "ja-short": [
    "今日はどこまで進めばいい？ 変更点だけ短く教えて。",
    "電車が遅れてる。先に店に入っててもらえると助かる。",
    "いまの説明の二つ目、手元のメモだと順番が逆かも。もう一度見てもらえますか。",
    "ありがとう。明日の分だけ先に決めよう。時間は夕方で。",
  ],
  "ja-design": [
    "公開前に一覧と詳細の状態が揃うよう、読み込み中に戻るボタンを押した場合を先に検証してください。失敗時は編集中の入力を保持し、画面の上部に再試行できる条件を示してください。既存の共有 URL は移行前後で同じ内容を指すものとし、移行の途中で参照先が混ざらないことを受け入れ条件に含めます。",
    "取り込み対象には再実行で同じ行が届くため、書き込み側で同一キーを照合する。初回だけ属性が欠ける既存資料も残っている。登録済みの値を空欄で上書きせず、日付の根拠を別の欄に保存する。検証には月末、時差をまたぐ操作、二人が同じ対象を更新する場合を含める。移行済みの資料は元の識別子で追えるようにする。",
    "比較に使った条件を、評価時点の状態に合わせて一緒に記録する。処理が途中で終了した場合、確認できた行までを記録し、残りの行は未確認のままとする。既存の集計は同じ行が再入力されても加算しない。作業の切り替え前に未処理の件数と再開先を明記する。比較に必要な場合だけ、原資料の該当箇所を読み戻せる参照を残す。",
    "通知設定は現在の端末だけで有効にし、再ログインの後も本人が選んだ周期を保持する。過去の利用者については値の欠落を許容し、初回起動時に既定値を同意済みとして扱わない。複数の規則が同時に当てはまる場合は、短い間隔を優先する。画面が閉じられた直後に保存が完了する競合を再現し、既読状態が後から巻き戻らないことを確認する。",
  ],
  mixed: [
    "CI runner が lease を失ったら stop し、owner が異なる receipt を上書きしない。retry は同じ requestId を使い、status の照合結果を添える。The coordinator can return an expired lease after a late heartbeat.",
    "The view subscribes to a stable store. 初回 render に必要な payload を小さくし、loader は ETag と observedAt を保持する。Cache invalidation is scoped to a single workspace.",
    "A pending receipt should survive restart. 再開時には upstream HEAD を照合してから patch を適用する。Timeout requires reconciling the previous action before any attempt to schedule it again.",
    "Search returns offsets into the original text. evidence ID を残し、range を渡したときだけ本文を読み直す。A missing source is reported as unavailable, with a capture timestamp when one was provided.",
  ],
  "typescript-javascript": [
    "export const activeKeys = (rows: readonly Entry[]) => rows.filter(({ state }) => state === 'active').map(row => row.key);\nconst first = activeKeys(entries).at(0) ?? null;",
    "async function loadReceipt(path: string): Promise<Receipt | null> {\n  const response = await fetch(path, { headers: { accept: 'application/json' } });\n  return response.ok ? await response.json() : null;\n}",
    "const { signal } = new AbortController();\nfor (const item of pending) {\n  if (signal.aborted) break;\n  await persist({ ...item, observedAt: Date.now() });\n}",
    "export type Action = { kind: 'read'; ref: string } | { kind: 'close'; code: number };\nexport function describe(action: Action) {\n  return action.kind === 'read' ? action.ref.trim() : String(action.code);\n}",
  ],
  "json-mcp": [
    '{"name":"evidence","inputSchema":{"type":"object","properties":{"ref":{"type":"string"},"limit":{"type":"integer","minimum":1}},"required":["ref"],"additionalProperties":false}}',
    '{"jsonrpc":"2.0","id":24,"method":"tools/call","params":{"name":"revision","arguments":{"path":"docs/overview.md","known":"hash-012"}}}',
    '{"content":[{"type":"text","text":"範囲を限定して取得しました。"}],"structuredContent":{"revision":"abc123","omitted":44,"confirmed":true},"isError":false}',
    '{"$defs":{"window":{"type":["object","null"],"properties":{"remainingPct":{"type":"number","maximum":100}}}},"properties":{"shortTerm":{"$ref":"#/$defs/window"}}}',
  ],
  markdown: [
    "# 手元での確認\n\n1. [試験仕様](docs/check.md) を読む。\n2. `npm test` の終了コードを記録する。\n\n> 観測時点を添えてください。",
    "## Accepted decisions\n\n| Flag | Description |\n| --- | --- |\n| `preview` | Dry run with a receipt |\n| `apply` | Saves the selected revision |",
    "### 再開操作\n\n- **保存済み**の座標を確認\n- 失敗した手順だけ再試行\n\n    node src/check.ts --local\n\n参考は[前回結果](results.md)。",
    "# Reference notes\n\nThe [public schema][schema] describes null values.\n\n> Details remain in the linked artifact.\n\n[schema]: ./schema.json",
  ],
  "ci-log": [
    "2026-10-15T09:31:27.221Z [runner] claim job=unit-41\n2026-10-15T09:31:28.804Z [node] PASS cache.test.ts (72ms)\n2026-10-15T09:31:28.900Z [runner] exit=0",
    "src/project.ts(317,18): error TS2345: Argument of type 'null' is not assignable to parameter of type 'string'.\n[verify] process exited with code 2",
    "2026-07-23 04:54:12.405 WARN fetch attempt=2 elapsed=2043ms cause=ETIMEDOUT\n2026-07-23 04:54:13.118 INFO receipt written status=failed step=checkout",
    "TAP version 13\nnot ok 3 - rejects duplicate observation IDs\n  ---\n  expected: 1\n  actual: 2\n  operator: strictEqual\n  ...\n# tests 9\n# fail 1",
  ],
  "structured-memory": [
    "schema: memorizer.session/v3\nproject: paper-index\nstatus: resumable\n\n## confirmed\n- 最新の差分を読み返した。\n\n## nextSafeAction\n保留中の比較表を確定する。",
    "id: receipt-triage\nkind: work\nstate: active\ncurrentTasks:\n  - 旧形式の再開手順を確認する\nnextSafeAction: 手元の記録と CI の状態を照合する",
    "## confirmed\n- Branch: work/alpha.\n- 差分の追跡は検証済み。\n\n## pending\n- 共有先の受け入れ試験。\n\n## nextSafeAction\n保存された receipt を参照する。",
    "---\nkind: session\nproject: bounded-projection\nstatus: resumable\n---\n\n# 統合作業\n安全に確定した方針と次回の照合先を残す。\n- sources: 仕様の第2節、CIの集計。",
  ],
  web: [
    "調査結果｜実行環境の公式ガイド（合成）。更新日 2026-05-02。接続時に識別子を送り、通知は購読開始後に届く。参照節: Lifecycle / Initialize. 対象版 3.2。",
    "Source: Example Vendor reference, § Retry. Checked 2026-09-10. The SDK retries transient responses only. List operations return a continuation token when additional entries are available.",
    "公式FAQ（合成）｜設定の反映時期。保存してから次の接続で適用される。既存の接続では旧設定が保持される場合がある。関連節: reconnect / compatibility。",
    "Evidence A: protocol reference, p. 9, specifies an optional daily series. Evidence B: release notes date the field to version 4.1. Implication: absence is compatible with an earlier client.",
  ],
  history: [
    "利用者: 先週の見積もりと今日の差が知りたい。\n回答: データを確認するので、対象を教えてください。\n利用者: 公開版だけ。内部用は別に残して。\n回答: 公開版の変更点二つをまとめました。\n利用者: 前回と同じ形式ならそのままで。",
    "User: We should keep the CLI arguments stable.\nAssistant: I will check the callers first.\nUser: Windows and Linux matter for the new watcher.\nAssistant: The Windows run succeeded; the Linux job is pending.\nUser: Save its run ID for next time.",
    "利用者: 第三案の調査だけお願いします。\n回答: どこまで比較するか確認しました。\n利用者: 実装はまだ始めないで。資料は二つ目だけ読み直して。\n回答: 該当節の引用元を追跡しました。\n利用者: その結果を踏まえて短い引き継ぎにして。",
    "User: レポートに二つの表があるね。\nAssistant: 左が計測済み、右が試算です。\nUser: この区別を継続して。前回の期間はいつまで？\nAssistant: 記録上、前回は月曜日までです。\nUser: 次は短期枠だけで前後を見たい。",
  ],
};
