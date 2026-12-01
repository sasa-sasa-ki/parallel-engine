# Parallel Engine

## 0.3.0 最小実用版（2026-12-01）

通常チャットと作業場の既存接続で、CPUによる局所抽出・根拠の再取得・リビジョン確認・適応選択・残量公開状態の5操作を実機で確認した。通常の作業はCPU優先とし、判断はHighに残す。

- 通常チャット：Workspace App の `project.run` で `context:call` を呼び、必要な範囲だけ抽出する。根拠不足時は `evidence` で原文を取得する。[接続手順](docs/chatgpt-connection.md)
- Codex：工程切替で利用枠を確認し、短い独立作業に分ける。Business委任は作業場の既存 `codex-switch/codex-business.mjs` を利用し、アカウントと残量を前後確認する。Parallel Engine本体から自動起動しない。複数チャットで枠を共有するため、同時実行数は必要に応じて抑制する。
- Soft Landing：`node src/landing-cli.ts resume token-030-current` で既存の保存点を読み戻せる。新規の保存・復旧手順は [運用手順](docs/safe-landing.md)。
- CPU抽出の15課題比較：15/15合格、対象payload削減中央値93.86%、High総tokens49.0%減（試験条件内のみ）。[測定条件](benchmarks/practice-results-030.md)

**適用範囲**：この最小版は既存のCPU経路と手動チェックポイントを利用する。専用v-cの本番登録、未統合の専門推論候補、本人によるhook信頼承認、選択セッションの明示公開、専用Pluginの全操作・GUI実機確認、通常ChatとCodex共通枠の実消費は残課題。公開されていない残量を推測せず、追加課金・GPU起動・信頼設定変更を自動で行わない。旧記録中の候補・未検証表記は当時の状態を示す。

作業場直下の独立したローカル実行基盤。GPT-6 Highの判断を維持し、入力の大きい検査・資料整理・LLM委譲を必要に応じてローカル処理し、短い結果と参照可能な証拠を返す。

- **正本**: https://github.com/sasa-sasa-ki/memorizer-data/blob/main/projects/token-compression/project.md
- **資料**: https://github.com/sasa-sasa-ki/memorizer-references/blob/main/ai/runtimes/parallel-engine-token-delegation-options-2026-11-05.md
- **配置**: `D:\@main\@workspaces\parallel-engine`
- **Runtime**: Node.js 24 TypeScript type stripping。依存パッケージなし。
- **Bridge Runtimeは必須依存にしない**。Ollamaまたは明示的なVirtual Bridge loopbackを使用。
- **MCP候補はローカルstdio**。ChatGPTへのリモート登録・本番接続は未実施。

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

## 2026-11-05 ささのはクロスレビュー修正（0.1.1）

- **日本語推定**: `src/tokens.ts` の言語認識proxyを採用。一律chars/4を廃止。ただし**未校正**であり、GPT-6 Highの実トークン数ではない。`node src/cli.ts calibrate <samples.json>` のmeasuredTokensは対象トークナイザーの実計測値を使う。
- **ローカル入力取得**: `inputRef: "relative/path"` を追加。`PARALLEL_SOURCE_ROOT` に絶対パスで明示した範囲のみNode側で取得。`realpath`でシンボリックリンク範囲逸脱を拒否し、ファイルは256KiBまで。現在は単一の許可ルートに限定し、workspace-coreでの複数workspace・git diff読取は未実装。
- **同時推論枠**: Semaphoreは解放時に待機者へ直接スロットを引継ぐ。DAGは完了次第後続処理を開始する非wave方式に変更。
- **診断圧縮**: 完全一致重複を`×N`に集約し、重大エラーを警告より優先。長い行は先頭・末尾を保持。圧縮はロスレスではないため、必要ならevidenceへ遡る。
- **状態確認**: `status` は短い投影のみ。`evidence <id> [offset] [length]` で範囲指定（1回最大5000文字）。切詰め前の推論出力も`evidenceMode: "local"`時のみローカル保持。
- **再開**: `resume <packet.json>` は明示呼出のみ。`running-unconfirmed`のチェックポイントとパケットhashの一致を要求し、成功済みのステップを再利用する。再開後は`inputMetricsPartial`で過去の計測欠落を示す。
- **MCP費用**: `expectedConversationTurns` / `expectedDelegatedCalls` でツール定義の文字量償却を見積もる。ChatGPTの実コストは未測定。
- **Role**: 共通`PARALLEL_OLLAMA_MODEL`のほか`PARALLEL_OLLAMA_MODEL_FAST`等の役割別設定を許す。

ローカルsourceの利用例（PowerShell。読取rootは対象範囲へ限定）:

~~~powershell
$env:PARALLEL_SOURCE_ROOT = 'D:\@main\@workspaces\parallel-engine'
node src/cli.ts run examples/local-source.json
node src/cli.ts status local-source-demo
# 同じpacketで未確定checkpointがある場合だけ:
node src/cli.ts resume examples/local-source.json
~~~

**未検証・未実装**: 通常Chat実トークナイザーの校正、Workspace Appからの横断scope/Pipework接続、evidence保持期限管理、専用v-cの実機品質・GPU負荷、ChatGPT共有枠の削減効果。

## Context Engine / v-c:paralell（0.2.0候補）

- `context`: 範囲・語句による局所取得、SHA-256差分照合、診断圧縮、原文再取得。local-onlyのrevisionであり正本remote authorityではない。
- `delegate`: 単一の専用推論プロファイル、短いreceipt、保存済み根拠の参照。Gateway未設定/失敗時に有料APIへfallbackしない。
- `PARALLEL_SOURCE_ROOT` はアクセスを承認した単一のルート。未承認データの保存・公開は行わない。stdio候補をネットワークに直接公開しない。
- `npm run mcp` / `npm run bench:context` / `npm run check`。benchは合成15課題の代理指標で、ChatGPT利用枠・実モデル品質の実測ではない。
- 専門プロファイル、教育、接続の詳細は [docs/vc-paralell.md](docs/vc-paralell.md)。専用モデル登録、128K本番評価、MCPリモート運用は未了。

### 通常ChatGPTの既存Workspace App接続（0.2.1候補）

`project.run` から `context:call` を利用し、PCでの局所抽出・診断圧縮・根拠参照を行う。既存認証を再利用し、専用MCPを新規登録しなくても動作する経路。初期scopeは本repository。詳細は [docs/chatgpt-connection.md](docs/chatgpt-connection.md)。

### Safe Landingとローカル文脈計測

Codexの利用状況と工程予算を `node src/landing-cli.ts` で照合し、`.parallel-state/` に再開点を保存できます。Codexのリポジトリフック、通常Chatの観測範囲の推定、複数の承認済みsourceを使う手順は [運用手順](docs/safe-landing.md) にあります。[校正・15課題の結果](benchmarks/practice-results.md) には、推定値とCodex実測値の条件を記録しています。

### Workflow RecipeとAdaptive Context（0.2.5）

既存のWorkspace Appの `project.run` から `context:call` の固定操作として呼びます。scopeは `parallel-engine`。依存関係と条件分岐はPC内のDAGで処理し、根拠IDと未確認項目を含むreceiptを返します。

| 操作引数 | 内容 |
| --- | --- |
| `["recipe","select-files","[{\"ref\":\"README.md\",\"query\":\"MCP\"}]"]` | 最大4件を局所取得。各項目の根拠IDを返す |
| `["recipe","revision-delta","[{\"ref\":\"README.md\",\"knownRevision\":\"<保持済みSHA-256>\"}]"]` | 同じ場合はリビジョンのみ、変化した場合は差分、比較元の本文が消えている場合は局所取得 |
| `["recipe","classify-log","[{\"ref\":\"ci-sample.log\"}]"]` | error・warningの出現数、重複を集約した診断抜粋、根拠 |
| `["recipe","reconcile-checkout","<取得済み状態JSONの相対パス>"]` | 現行・PR・CIの写しとローカルGitのHEADを照合。元経路の鮮度は未確認として返す |
| `["adaptive","{\"task\":\"review\",\"sources\":2}"]` | 必要範囲と根拠の有無から取得方式を提案。操作の実行は既存経路で個別に判断 |

`reconcile-checkout` の写しには `schema: "parallel-engine.checkout-capture/v1"`、`observedAt`、照合する `currentHead`、`pullRequest: { state, head, mergeCommit }`、`ci: { sha, ok, dryRun }` を設定します。merge後はPRのmerge commitで比較します。情報がない項目は取得不能、判定には既存の正本・GitHub・workspace-ciの現行読取を使います。

`adaptive` の作業分類は `dialogue`、`research`、`canonical`、`design`、`implementation`、`fix`、`review`、`handoff`。確認した内容に応じて `retainedRevision`、`needChanges`、`dependentReads`、`requiresOriginal`、`evidenceIncomplete`、`canonicalApplies`、`workspaceApplies` を指定します。許諾済みのローカル推論は `semanticDelegation`、`localInferenceApproved`、既存の推定量 `estimatedSourceTokens` が揃った場合の候補です。

[実測の比較](benchmarks/optimization-025.md) · [通常チャットの比較課題](benchmarks/ordinary-chat.md)
