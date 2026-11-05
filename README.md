# Parallel Engine

作業場直下の独立したローカル実行基盤。GPT-6 Highの判断を維持し、入力の大きい検査・資料整理・LLM委譲を必要に応じてローカル処理し、短い結果と参照可能な証拠を返す。

- **正本**: https://github.com/sasa-sasa-ki/memorizer-data/blob/main/projects/token-compression/project.md
- **資料**: https://github.com/sasa-sasa-ki/memorizer-references/blob/main/ai/runtimes/parallel-engine-token-delegation-options-2026-11-05.md
- **配置**: `D:\@main\@workspaces\parallel-engine`
- **Runtime**: Node.js 24 TypeScript type stripping。依存パッケージなし。
- **Bridge Runtimeは必須依存にしない**。初期推論ProviderはOllamaのループバック接続のみ。
- **MCPへは未登録**。登録する場合、ツール定義・引数・返答の総負担を比較すること。

## 最小実行

```text
node --test tests/engine.test.ts
node src/cli.ts run examples/diagnostics.json
node src/cli.ts status demo-errors
node src/cli.ts evidence <evidenceId>
```

`PARALLEL_OLLAMA_MODEL` にローカルで動くモデル名を指定した場合にのみ、`infer` stepがOllamaへ接続します。未指定の場合は決定的な`extract` / `merge`のみ動作し、`infer`は失敗として返します。失敗を成功へ置換しません。

## Taskの意味

- `extract`: 行指向の診断/パスを優先して入力を圧縮。LLM不使用。
- `infer`: 役割laneをモデルへ対応させるProvider。初期同時上限2。
- `merge`: 依存タスク結果の統合。LLM不使用。

入力は最大24 step、IDはパスに使用できない固定表現、依存はDAG（cycle不可）。論理並行数は初期8、実モデル推論は同時最大2。実機VRAMと速度の検証なく増やさない。

`maxReceiptChars` で上位へ返す最終概要を制限。元入力を保存するには `evidenceMode:local` を明示する。証拠は `.parallel-state/`（Git除外）へ置く。外部サービスには送信しない。委譲先への機密・個人情報の入力は慎重に扱う。

## CIと品質

コード変更は `workspace-ci` を標準とする。ローカルの `node --test` は開発者による先行検証であり、workspace-ciの成功に代替しない。新しいGitHub Actionsは用意しない。

## 将来の薄い外部Adapter

ChatGPTのMCP/Plugin連携は、`submit / status / receipt / evidence` の最少機能を1～2ツールにまとめる。接続しても、その時点でHighの実使用量が減ると証明されたわけではない。短い処理は委譲せず、長い出力や多段調査のみ費用対効果を計測する。

## ささのはへの引継ぎ

正本のP0 project、現在のGit HEAD、テスト結果、未完了ゲートを読んでから作業する。独立した補助review・資料整理は可能だが、モデルや外部サービスに未承認のwrite権限を直接渡さない。

## MCPを呼ぶ前の代理指標

`node src/cli.ts estimate examples/cost-estimate.json` で、直接投入予定の文字量と、ツール引数・返答・定義の概算からMCPを呼ぶ価値を判定する。**ChatGPTの課金枠や内部推論トークンを計測するものではない**。小さな処理は原則そのまま扱い、MCP接続は正式なA/B測定後に検討する。
