# ささのはクロスレビュー対応記録 — 2026-11-05

対象: `sasa-sasa-ki/parallel-engine` main `2648980` の独立レビュー3通。レビュー送信者: ささのは。本文の無断複製はせず、技術指摘と対応状態のみ記録。

## 修正済み

| 指摘 | 対応 |
|---|---|
| chars/4が日本語で過小 | 言語認識proxyへ変更、`tokenEstimateMethod`で**未校正**と明示。実測校正は未了 |
| ChatGPTがinline本文を先に持っている | `inputRef`+明示local `PARALLEL_SOURCE_ROOT`で取得。realpath範囲制限。workspace-core横断adapterは別タスク |
| Semaphore競合 | 枠を解放時に待機者へ直接引継ぐ方式。80競合試験 |
| ログ重複・警告過多・長い行の後半欠落 | exact-line `×N`、エラー優先、長い行の両端保持 |
| statusの巨大JSON | 要約投影を既定とし、evidenceをoffset/lengthで範囲指定 |
| ツール定義の固定費 | 会話ターン/委譲回数でproxy償却する任意パラメータを追加 |
| mergeのinput/instruction無視 | 自身のinput、instruction、依存結果をまとめる |
| wave単位のhead-of-line待ち | 独立step完了直後に依存stepを起動するDAGスケジューリングへ変更 |
| num_predictで日本語が早期終了する可能性 | 保守的なgeneration上限へ変更。実モデル出力は未測定 |
| 切詰め前の推論出力を復元できない | `evidenceMode:local`で別output evidenceを保持 |
| checkpoint後のresumeが無い | 明示resume、packet hash照合、成功済みtask再利用、`inputMetricsPartial` |
| ローカルsource改変後のresume | source digest照合を追加。不一致は中止 |
| roleが同一model | role別環境変数を追加。実モデルの性能差は未測定 |

## 未完了（次の工程）

- **G1優先**: 日本語/混在入力の実トークナイザーによる校正結果、15課題Baseline D/Aの品質評価。
- **G2優先**: workspace-core/Pipework経由のsource取得、局所Git diff、role別providerの実機検証。
- **G3以降**: ChatGPTツール定義の最少化とA/B、正本frontmatter digest + 差分投影、MCP経由の短いReceipt。
- **運用前**: evidenceの保持期限/容量管理、実GPU推論のVRAMピーク・レイテンシー測定、ローカル/共通状態のrecover。
- ChatGPTの実利用枠節約は未実証。文字量proxyを請求・共有枠の事実として扱わない。

## 検証

- ローカルNode 24の回帰テスト: 26件成功（CLI、Semaphore、ローカル取得、resume source照合を含む）。
- workspace-ci mainでの最終検証: Gitにpushしてから実施し、そのreceiptは本記録の後続チェックポイントへ追記する。
- GPU空き量の変動が大きいため、今回の実モデル推論は試験していない。

## 再開点

- source: `D:\\@main\\@workspaces\\parallel-engine`
- 正本: `memorizer-data/projects/token-compression/project.md`
- 次: 26テストの正式CI → 正本チェックポイント → 日本語の実測校正とG1比較。
