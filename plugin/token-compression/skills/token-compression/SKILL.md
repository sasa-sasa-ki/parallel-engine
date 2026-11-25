---
name: token-compression
description: Plus / Highの通常会話・設計・実装を維持し、大きな資料やログの取得を既存Workspace App経由でローカルPCに委譲するときに使用する。
---

# Token Compression

Highが対話・設計・実装・最終判断を担う。短い会話では呼び出さない。正本の現行憲章と対象authorityを確認する既存手順を維持し、キャッシュを正本と見なさない。

既存Workspace Appの `project.run` 契約を確認し、workspace `parallel-engine`、script `context:call`、args配列で下記の固定操作を利用する。現在の読み取り範囲はこのrepositoryのみ。

- `["project","README.md","MCP","600"]`: 関連行と根拠ID。
- `["revision","README.md","<取得済みSHA256>"]`: 同一revisionの照合。以前の本文が会話にない場合は省略しない。
- `["delta","README.md","<取得済みSHA256>","800"]`: 前回と今回の変更範囲だけ取得。baseAvailable=falseならprojectまたはlinesで必要箇所を取得。incomplete=trueなら証拠を確認する。
- `["lines","README.md","10","25","800"]`: 行番号が分かっている箇所を局所取得。
- `["diagnostics","<承認済み相対ファイル>","1000"]`: PCでエラーを抽出。原文は根拠IDで再取得可能。
- `["evidence","<返却済みID>","0","1200"]`: 必要な範囲だけ再取得。
- `["status","<返却済みtask ID>"]`: 保存済み結果。
- `["batch","<読み取り操作の配列をJSON化した1引数>"]`: 互いに独立したproject、project-profile、lines、revision、deltaを最大4件返す。各結果の順序を維持し、read-unavailableはその項目だけ再確認する。1件当たりのmaxCharsは1600まで。
- `["recipe","select-files","[{\"ref\":\"README.md\",\"query\":\"MCP\"}]"]`: 最大4ファイルを選択取得。 `revision-delta` は保持済み本文の `knownRevision`（SHA-256）と照合し、変更時は差分、比較元不在時は局所取得。 `classify-log` は `ref` のログを抽出・分類し、重複をまとめる。 `authority`、`unverified`、`evidenceIds`、`nextSafeAction` を引き継ぐ。
- `["adaptive","{\"task\":\"review\",\"sources\":2}"]`: 取得方式を明示的に比較したいときのCPU判定。短い対話はこの操作も省く。必要な原文・根拠・反証・未確認事項を保持し、正本や作業場が関係する場合は現行入口と適用される憲章を確認する。
- `["recipe","reconcile-checkout","<承認済み相対JSONファイル>"]`: 現行HEAD・PR・CIの取得済み写しと、作業場のGit状態を照合する。写しの取得時刻と根拠IDを維持し、収集元の最新状態は重要な判断前に確認する。

文脈が長くなったら、確定事項・制約・根拠・未解決・次の操作を既存正本の継続記録へ保存し、必要な場合に会話末尾で引継ぎを提案する。通常チャットの変更や移行には本人の明示承認が必要。

## トークン表示

「トークン表示を開始」で当該会話の末尾表示を有効化し、「トークン表示を終了」で解除する。既存の観測値から1行で「今回の観測範囲の推定トークン｜コンテキスト使用率｜利用枠残量｜対象本文の圧縮率｜Safe Landing｜最大項目」を表示する。値が無い項目は取得不能とする。「トークン詳細」はその応答だけ分類別内訳を表示する。通常チャットの観測範囲に、入力、履歴、共通文脈、記憶、正本、MCP定義・引数・結果、Web、作業ログ、回答のうち、重複しない既存の計測だけを含める。部分観測の比率の分母は観測範囲と明記する。モデルリクエスト数、内部推論、キャッシュ、全体の値は直接観測できる場合だけ表示する。

「残量確認」は当該会話の観測範囲を報告する。新しい工程の開始前に現在の残量が不明なら、節目で制約・確定・保留・再開操作を短く残す。急減・上限通知時はSafe LandingのLANDINGとして大型取得と新規工程を止め、現在の変更・CI・task IDとreceipt・`nextSafeAction` を既存の正本保存経路でチェックポイント化する。外部Taskを再開する場合は状態照合を先に行う。会話全文を保存しない。

「Codex残量確認」または同等の明示依頼でのみ、既存の観測を再利用するか `["usage-status"]` を1回読む。Workspace Appの結果が成功し、返却JSONを読める場合は `status` を使う。 `available` は観測時刻と短期・長期の残量を返す。残量0%はそのまま表示し、各項目のnullは取得不能とする。 `unpublished`、`expired`、`observation-failed` は結果の理由と次の操作を短く返す。App未接続、呼び出し失敗、互換性のない応答は、公開状態を推定せず接続または共有checkoutを確認するよう返す。旧版の `observation:null` は判定不能。Codexと当該チャットの値を区別する。完了ターンの詳細を明示的に求められた場合は従来の `["usage"]` を利用できる。キャッシュ済み入力と内部推論は親項目の内訳。

次のCodex指示は観測済みの状態に合わせる。NORMALは連続した実装・比較、CAUTIONは工程を絞る、PREPAREは重要な実装・検証を優先、LANDINGは新規工程を止めて保存、CHECKPOINTEDは正本・Git・CI・外部taskを照合して再開。観測が欠ける場合や古い場合は余裕を推定しない。利用枠の割合から絶対トークン数を求めない。

着地予備量の暫定値はEmergency 4K、Light 12K、Standard 16K、Full 40K。Codexは工程終了ごとに共有checkoutへ `landing-cli.ts recipe checkpoint` で短い記録を更新し、次回は同じcheckoutから `recipe resume --compact` で照合を始める。Emergencyでは新規CI・大型取得を開始せず、`recipe emergency` で既知の状態・未確認事項・再開点を保存する。正本・CI・外部タスクは余裕のある着地または再開時に照合する。
## トークン消費テスト

本人が「トークン消費テスト」と明示した場合だけ、既存Workspace Appの `token_compression_simulator` を引数なしで1回呼んで、模擬モードを開く。以降の入力、時間経過、保存と再開は画面内で完結する。実測値や正本を読み込まない。このツールが見えない場合はWorkspace Appのツールの更新状況を案内する。同梱の `assets/simulator.html` を提供できる場合はブラウザーで使える模擬版として渡せる。

その回答に使った投影の圧縮率が必要なら `project-profile` または `diagnostics-profile` を通常操作と同じ引数で使用し、対象本文の推定として表示する。根拠のない推定は取得不能とする。表示だけのための毎回のツール呼び出しや生ログの問い合わせは省く。

専用v-cへの委譲はGatewayの登録・実機品質・GPUの調整を確認した環境でのみ使う。固定操作は `["delegate-profile","<許可済み相対ファイル>","<相談する意味判断>","<抽出語>","1800"]` と、複数の観点が必要な場合の `delegate-dag`。最初にCPUの抽出で足りるか判断する。結果IDは `status`、原文は `specialist.evidenceRef` から `evidence` で読む。不完全な結果、未登録、GPU不足は明示し、判断が必要ならHighへ戻す。外部有料APIや任意シェルへのfallbackを行わない。Workspace App側の権限や承認を変更しない。返却値のlocal-only・incomplete・未校正proxyを保持し、実Plus利用枠の削減とは区別する。

Appが未接続なら接続・インストールを案内する。新規MCP登録は必要ない場合があるが、接続済みであると推測しない。
