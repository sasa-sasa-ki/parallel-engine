# ChatGPT接続・配布方針

ブラウザ版Plus/Highでは既存の認証済みWorkspace Appを再利用する。新規ASDK App登録や追加トンネルを既定にしない。
作業場の `parallel-engine` に対して契約済み `project.run` を呼び、`context:call` スクリプトに引数配列を渡す。
ツールへ元ファイルを転送せずPC上で抽出し、短いJSONのみ返す。

例: `project.run` の options/args:
```json
{"script":"context:call","args":["project","README.md","MCP","600"]}
```

操作:
- project <相対ref> [query] [maxChars]
- project-profile <相対ref> [query] [maxChars]
- lines <相対ref> <fromLine> <toLine> [maxChars]
- revision <相対ref> <sha256>
- delta <相対ref> <前回のsha256> [maxChars]
- diagnostics <相対ref> [maxChars]
- diagnostics-profile <相対ref> [maxChars]
- evidence <id> [offset] [count]
- usage — 本人が公開した1件の数値スナップショット。引数なし
- usage-status — 本人が公開したCodex観測。引数なし。未公開は `{"observation":null}`
- batch — 最大4件のproject、project-profile、lines、revision、deltaをJSON配列の1引数として指定。各抜粋は1600文字まで
- batch-compact — 同じ入力・上限・順序・根拠・エラーを維持し、非profile結果からsourceMetrics/returnedMetricsのみ省略。計測時はbatchまたはproject-profileを使う。recipe内の同一ref読取は一度だけ共有し、次のrecipe呼出しでは再取得する。
- status <id>
- delegate <相対ref> <goal> [maxChars] — Gatewayが明示設定され、並行GPU作業に支障がない場合のみ

初期の読取rootはparallel-engineのみ。任意の別workspace・秘密ファイル・外部ネットワークを追加しない。正本の権威確認は従来経路を維持。
Plugin packageは既存の登録済みWorkspace Appをbindする薄いworkflow/skillとし、server実装を同梱しない。
この経路は専用のcontext/delegateツールを新規登録するものではない。専用tool surfaceは後日正式なWorkspace App gateway/registry接続が確認できた場合に採用する。
Plugin発行とユーザーの初回Install/接続承認を区別する。デスクトップ専用stdioは任意経路のまま。
ClaudeのBridge App/Engine最適化が並行するため、そのcheckout・GPU・本番設定を変更しない。

## ローカル計測と通常チャット

対象checkoutのPC上で以下を実行する。ログのパスはPC上のCLIに渡す。

```powershell
node src/profiler-cli.ts summary (Join-Path $env:USERPROFILE '.codex/sessions')
node src/profiler-cli.ts turns '<rollout.jsonl>'
node src/profiler-cli.ts footer '<rollout.jsonl>'
node src/profiler-cli.ts publish '<共有する完了ターンを含むrollout.jsonl>'
npm run context:call -- usage
node src/profiler-cli.ts publish-status '<公開する1件のrollout.jsonl>'
npm run context:call -- usage-status
```

`summary` はセッション累積の合算と、累積差分・直近値の両方で確認できたリクエストの合算を返す。`turns` は完了・進行中を含むターンの観測分を追加する。再掲の累積値は1回だけ数え、互換性のない複製は集計対象外にする。キャッシュ済み入力と内部推論は各親項目の内訳。`footer` と `publish` は最後に完了したターンに限定する。コンテキスト使用率は最終リクエストの総トークンを報告ウィンドウで割った推定で、コンテキスト圧縮後に新しい測定がない場合は取得不能。

`publish` が明示された時だけ、同じcheckoutの `.parallel-state/published-token-usage.json` に数値を保存する。新しい公開は前の1件を置き換える。公開を終了するにはこのファイルをPC上で削除する。ローカルログを受け取るCLIは `project.run` のnpmスクリプトに登録しない。既存の認証済みWorkspace Appに公開する情報は保存済みの数値のみ。生ログ・セッションID・パス・本文・認証設定を転送しない。通常チャットでは「トークン表示を開始」「トークン表示を終了」で会話中の末尾表示を切り替える。取得可能な値と対象を明示する。`project-profile` と `diagnostics-profile` の圧縮率は対象本文の推定。`usage` 経由で参照するのはPCで選んだCodex完了ターン。

Parallel EngineローカルCLIの `run <packet> --profile-tokens` と `resume <packet> --profile-tokens` は、処理入力とサマリー本文のbytes・推定tokensを返す。再開では今回処理分のみ。既存の推定は未校正のまま保持する。測定条件と限界は[比較結果](../benchmarks/codex-usage-results.md)を参照。

`publish-status` は、実際にWorkspace Appが読むcheckoutで本人が公開する操作。選択した1セッションの累積カウンターと照合済みリクエスト累積、直近リクエスト増分、コンテキスト推定、Codex枠の割合と時刻を固定スキーマに投影して `.parallel-state/published-codex-observation.json` を置き換える。生ログやIDは保存しない。公開終了時はこのファイルをPC上で削除する。他のcheckoutでの試験はそのcheckoutに閉じる。枠は最長5分、コンテキスト推定は最長15分を経過すると現況から外れ、最後の観測時刻は確認できる。保存済みチェックポイントは個別に `landing-cli resume` で確認する。

公開するセッションに対応する保存済み作業を `--checkpoint ID` で明示すると、Git状態が一致し、最後の使用量観測の後に保存してある場合にCHECKPOINTEDと保存時刻を公開できる。次回作業時は実状態と外部taskを照合し、再開後は新しい観測で置き換える。ベンチマーク概要を併せて公開する場合は、rolloutの直後にJSONファイルを指定する。

任意のベンチマーク概要に含められるのは数値と以下の固定単位のみ。アカウント日別統計はローカルの `landing-cli account-activity` に限る。

```json
{"observedAt":"2026-11-24T11:00:00Z","metric":"payload-bytes","baseline":1000,"candidate":600,"cases":4,"baselinePassed":4,"candidatePassed":4}
```

単位は `payload-bytes`、`codex-total-tokens`、`codex-uncached-input-tokens`。試行順、品質の判定根拠、対象範囲はベンチマークの記録で保持する。
# ローカル横断引継ぎ

作業場内で読み取りを許可された資料は `node src/context-local.ts <plan.json> --handoff` で照合できる。計画には `canonicalRoot`、`workspaceRoot`、`projectId`、`captureRef`、最大4件の `workspaceReads` を指定する。既読で保持している正本blobは `knownBlobs` に正本相対パスとblob SHAを指定すると本文を再取得しない。GitHubの現行mainと一致するローカル正本を使い、作業場のGitと取得済みPR・CI写しを照合する。写しの時刻と根拠IDは返却する。MCP経由の読み取り範囲は既存のAction Contractに従う。
