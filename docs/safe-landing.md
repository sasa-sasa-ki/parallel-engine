# Safe Landingと選択的文脈取得

## Codexの作業前・工程切替時

```powershell
node src/landing-cli.ts status '<現在のrollout.jsonl>' '<stage.json>'
node src/landing-cli.ts hook-stage '<現在のrollout.jsonl>' '<stage.json>'
node src/landing-cli.ts account '<認証済みCodex実行ファイルの絶対パス>'
node src/landing-cli.ts account-activity '<認証済みCodex実行ファイルの絶対パス>'
node src/landing-cli.ts checkpoint '<同じ作業の識別子>' '<brief.json>'
node src/landing-cli.ts resume '<同じ作業の識別子>'
node src/landing-cli.ts goal '<認証済みCodexの絶対パス>' '<thread ID>'
node src/landing-cli.ts stage '<現在のrollout.jsonl>' '<認証済みCodexの絶対パス>' '<thread ID>' '<stage.json>'
node src/landing-cli.ts lifecycle '<lifecycle.json>'
node src/landing-cli.ts recipe checkpoint '<同じ作業の識別子>' '<現在のrollout.jsonl>' '<brief.json>'
node src/landing-cli.ts recipe resume '<同じ作業の識別子>' '<現在のrollout.jsonl>'
```

`status` はロールアウトの末尾1 MiBをPC内で照合する。コンテキストは直近のリクエストからの推定で、累計tokensとは独立。`account` はApp Serverの `account/rateLimits/read` を1回呼び、短期・長期の使用率とリセット時刻を読む。`account-snapshot <reply.json> <observedAt>` で、別の認証済みクライアントが取得した応答も入力できる。[App Serverの公式仕様](https://learn.chatgpt.com/docs/app-server)

`account-snapshot` は `account/rateLimits/updated` と `thread/tokenUsage/updated` の通知の検証にも使える。`account-activity` は `account/usage/read` を1回呼び、日別バケットと累計・ピーク・最長ターン・連続日数をローカルで返す。日付の欠落は補完しない。通常チャットを含む範囲は未確認。活動統計と利用枠は独立しており、相互の換算には使わない。

利用枠は報告された期間で分類する。欠損、古い観測、リセットを過ぎた情報は判定から外す。割合をtokensに換算しない。圧縮やモデル切替後は新しい観測を待つ。直近のコンテキスト増加速度と累計トークンの増分は別に観測する。`stage.json` に予定の追加コンテキスト、呼出回数、1回の入力負担、工程時間を指定すると予測に使う。

```json
{"additionalContextTokens":5000,"toolCalls":4,"contextTokensPerTool":600,"durationMinutes":2}
```

既定の使用率閾値は70%でCAUTION、85%でPREPARE、90%でLANDING。利用枠は短期・長期の割合と速度を独立して判定する。コンテキストでは工程予測と着地予備量の合計を残りと比較する。

| 着地方式 | 暫定予備量 | 保存と照合 |
|---|---:|---|
| Emergency | 4,000 | 既知のGit・CI・task、未確認事項、再開点を保存。新規CI・大型取得は開始しない |
| Light | 12,000 | 小さな工程の保存とローカル読み戻し |
| Standard | 16,000 | 正本・Git・既存CI receipt・外部taskの照合を伴う保存 |
| Full | 40,000 | 複数サービスの統合・配布・復旧座標を揃える着地 |

通常はLightを予定し、大型工程またはPREPARE以上ではStandardを予定する。Fullが必要な工程では事前に `landingMode` を `full` に設定する。急減、上限通知、目標予算枯渇、予定した着地の余裕不足ではEmergencyへ切り替える。旧 `landingScope` の `checkpoint`／`reconcile`／`release` は引き続き4K／12K／16Kの指定として受け付ける。

`landing-cli.ts calibrate <測定JSON>` は `[{ "mode": "full", "peakContextIncrease": 28263 }]` などのコンテキスト増分から、観測最大値に25%と1K刻みの余裕を設けた `reserveOverrides` を出力する。暫定値を下限にし、採用する場合は `status` の第3ファイル引数へ渡す。旧 `reserveTokens` の明示上書きも利用できる。

工程末は作業worktreeから `recipe checkpoint <key> <rollout> <brief> --shared-checkout <共有checkout>` で同じキーを更新する。Gitの記録は作業worktree、保存先は同じGitリポジトリの共有checkoutになる。次回は共有checkoutから `recipe resume <key> <rollout> --compact` を使う。保存時と異なるbranch／HEADは照合対象になる。Emergencyでは共有checkoutから `recipe emergency <key> <brief>` を使う。この経路はローカル保存と読み戻しだけを行い、briefに `knownGit` があれば既知の座標として保持する。再開時は毎回Gitを照合する。

同じリセット窓で5分以内に利用枠が10ポイント以上減った場合はLANDING。工程の終了までに85%または90%の使用率へ達する見込みでも早めに判定する。取得不能・失効はそれぞれ理由を表示し、未観測の枠を有余裕とは扱わない。観測が不足したまま工程の予測が4,000 tokens以上ならPREPARE。明示の `reserveTokens` がある場合は従来どおり固定値を使う。 `hook-stage` で選んだセッションの工程予算をフックにも適用し、工程終了時は同じコマンドのファイル引数を `--clear` にする。

`stage` は選んだロールアウトとthread IDの一致を確認し、`thread/goal/get` で目標の予算・利用量・状態を取得する。`expectedGoalTokens` を `stage.json` に加えると、進行中の目標の残予算を工程予測と比較する。予算不足、または工程が着地予備量を使う見込みならPREPARE、使い切りはLANDING。取得不能時は既存の文脈・利用枠で判定する。目標の記録と利用枠は独立した観測で、製品CLIの目標操作は読み取り専用。

`lifecycle.json` は `plannedRequests` と、`options` 内の `continue`、`compact`、`new-session` を指定する。各方式に `averageInputTokens`、`growthPerRequest`、`transitionTokens` を入れる。観測済みなら `cacheHitRate`（0～1）と `transitionUncachedInput` を添える。継続の移行負担は0。移行側は準備、圧縮、保存、再開、再調査の実測範囲を合計する。[測定結果と制約](../benchmarks/optimization-025.md)

`brief.json` の例。

```json
{
  "goal":"プロジェクトの目的",
  "constraints":["既に採択済みの制約"],
  "completed":["完了済みの工程"],
  "current":"現在の実装状態",
  "pending":["未完了事項"],
  "unverified":["未検証事項"],
  "references":["project.md の参照先"],
  "pullRequests":["owner/repo#123"],
  "ci":["run ID と観測時点の状態"],
  "verification":["最小検証と結果"],
  "canonical":{"ref":"正本のcommitとsession path","state":"read-back"},
  "externalTasks":[{"id":"task ID","receipt":"既存のreceipt参照"}],
  "nextSafeAction":"task IDの実状態を照合し、必要な検証から再開する"
}
```

状態・Gitのbranch/HEAD・dirty state・変更ファイルを`.parallel-state/`に保存し、同じ内容を読み戻せた時点でCHECKPOINTEDを返す。検証待ちや失敗もbriefに残す。外部taskの応答が失われた場合はIDと確認済みreceiptを保持し、receiptが分からない場合は`null`を指定する。正本の継続記録は既存の`memory/sessions/`へ保存し、実際に読み戻せた場合だけ `canonical.state` を `read-back` にする。未完了なら `pending` を指定する。再開コマンドはGitの差分と再照合の要否を返す。対象の正本・CI・外部taskの現行状態を既存ツールで照合してから、保存済みの`nextSafeAction`へ進む。briefと正本には生ログ、シークレット、会話全文を入れない。

固定Recipeは残量観測とローカルGit・チェックポイントの操作を1回にまとめる。保存は検証済みbriefを使い、保存直後に同じ内容を読み戻す。再開の結果には現行観測と、再照合が必要な正本・CI・外部タスクの参照が含まれる。外部の現行状態は応答に含まれる既存の参照から照合する。観測が取得不能でも保存でき、取得不能をそのまま返す。

### Codex hookの導入

このcheckoutの`.codex/hooks.json`は、会話入力前、対応ツールの終了後、圧縮の前後で状態の変化を短く通知する。リポジトリを信頼したうえでCLIの`/hooks`で定義を確認し、利用者が承認する。Windows・UnixともcheckoutのGitルートから新規セッションを起動する。合成の長文turnを作り、`/compact` の前後で対応通知、最新の文脈観測、checkpoint保存・再開を確認する。フックは判定の通知専用。作業の制止、外部taskの照合、保存の内容確認は実行者が行う。[Codex hooksの公式仕様](https://learn.chatgpt.com/docs/hooks)

### 共有checkoutへの明示公開

利用者が公開する1セッションを選び、実際のWorkspace Appが読む共有checkoutへ次を1回実行する。

```powershell
npm --prefix '<共有parallel-engine checkout>' run usage:publish -- '<選択したrollout.jsonl>'
```

公開項目は許可済みの集計値、観測・失効時刻、セッションIDの指紋とSafe Landing状態。観測ごとの鮮度を検査し、公開は最長5分で失効する。通常チャットでは「Codex残量確認」で失効時刻と対象の指紋を照合する。生ログ・会話原文・認証情報は公開ファイルに含まれない。

`usage-status` は公開状態を `unpublished`、`expired`、`observation-failed`、`available` で返す。Workspace Appの呼び出し自体の失敗はチャット側で接続不良として案内する。失効時は観測値を返さず、正常取得時は0%を保持する。

### 通常Chatの模擬モード

Pluginを有効にし、「トークン消費テスト」と明示すると、既存Workspace Appの `token_compression_simulator` が開く。仮想条件の変更と保存・再開は画面内で完結する。単体ブラウザー用とAppのMCPリソースには `npm run simulator:build -- <出力HTML>` で生成した同じHTMLを使用する。

## 通常Chatで観測できた項目

`node src/profiler-cli.ts chat <samples.json>` はPC内で入力されたテキストだけを集計する。例えば `{"samples":{"userInput":{"text":"対象の入力","complete":true},"mcpResults":{"text":"返却の一部"}},"observedModelRequests":1}`。取得範囲が完全なテキストでもトークン値はestimated。部分テキストはpartial。内部推論、キャッシュ、全体量はunavailable。分類の割合は観測サンプルの合計に対する比率。実際の通常Chatの使用量は提供されていない。Pluginは明示指示で末尾表示を有効化し、取得済み数値のみを使用する。

複数ターンや複数のMCP呼び出しを集計する場合は `{"observations":[{"id":"t1-tool1-result","category":"mcpResults","text":"返却された本文","complete":true}]}` の形式を使う。同じ観測のコピーには同じIDと分類を付け、実際に別の呼び出しで再取得した結果には別IDを付ける。入力と履歴、MCP結果と正本・Web・CI等の本文は重ねて渡さない。範囲が部分的な分類はpartialを維持する。方法は `language-aware-uncalibrated-v1`。通常チャットの誤差と校正版は取得不能。

## Context Engineのローカル一括取得

`node src/context-local.ts <requests.json> [--packet]` は明示された複数rootから最大12件を投影する。`workspace` はソースや引き継ぎなどのローカルファイル。`canonical` は正本の既知のoriginとGitHub mainを照合し、同じcommitのGit blobから読む。`knownBlob` は同一作業で本文が保持されている場合に指定できる。正本の入口・憲章の現行確認は既存手順で行う。`ci` と `web` は既存経路で取得した許諾済みローカル写しに `sourceRef` と `capturedAt` を指定する。

```json
[
  {"kind":"canonical","root":"D:/approved/memorizer-data","ref":"projects/token-compression/project.md","query":"nextSafeAction","maxChars":800,"sourceId":"memorizer-data","stable":true},
  {"kind":"workspace","root":"D:/approved/parallel-engine","ref":"docs/safe-landing.md","fromLine":3,"toLine":12,"maxChars":800,"sourceId":"parallel-engine"}
]
```

`--packet`では変更されない投影を先頭にし、同じ出典・リビジョン・根拠・本文だけを重複排除する。変動情報は後ろへ置き、先頭部分の指紋で変更を検出する。ローカル根拠は同じsourceの `operation: "evidence"` とID・範囲で回収できる。Appの共有根拠とは別の保存先を使う。サーバーのキャッシュは実測値で評価する。


## 作業場からの明示的なCodex CLI連携（次期候補）

既存のChatGPTログイン済みCodex実行ファイルを絶対パスで明示指定する。作業場のproject.runで固定scriptを利用する。

```powershell
npm run usage:account -- '<実行ファイルの絶対パス>'
npm run codex:read -- '<実行ファイルの絶対パス>' '<限定された読み取り専用の作業>'
```

usage:accountは公式App Serverでアカウント利用枠を直接観測する。個別セッションの明示公開や通常Chatの利用量とは別で、実行の明示依頼が必要。codex:readはChatGPTログインを確認し、読み取り専用sandbox、既存の信頼境界、GPT-6.2 Sol High指定、閉じた標準入力、有限timeoutで一度実行する。出力は最終応答と観測できた利用量に限定し、モデル指定は要求値である。生イベント・認証情報は返さない。実行自体はCodex利用枠を消費する。変更作業の遠隔委譲は別の明示的なwork packetと対象workspace、権限確認、成果物/receipt検証を必要とし、この読取コマンドからは行わない。
