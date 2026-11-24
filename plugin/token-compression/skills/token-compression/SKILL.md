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

## トークン表示

明示的に「トークン表示を開始」と指定された会話では、以後の最終回答末尾に1行で「トークン使用量・内訳｜コンテキスト使用率｜圧縮率」を表示する。「トークン表示を終了」で解除する。通常チャットのこの応答に関するCodex実測、内部推論、Plus利用枠は取得不能。Codex完了ターンの数値を求められた場合のみ `["usage"]` で本人がPC側で公開した最新スナップショットを1回読む。数値はCodex完了ターンの観測分と明示し、キャッシュ済み入力は入力の内訳、内部推論は出力の内訳として表示する。コンテキスト使用率は取得できた直近リクエストの推定。スナップショットを次の応答の新しい測定値として再利用しない。

その回答に使った投影の圧縮率が必要なら `project-profile` または `diagnostics-profile` を通常操作と同じ引数で使用し、対象本文の推定として表示する。根拠のない推定は取得不能とする。表示だけのための毎回のツール呼び出しや生ログの問い合わせは省く。

専用v-cへのdelegateはGateway実機品質確認と並行GPU作業との調整が済むまで通常運用に含めない。外部有料APIや任意シェルへのfallbackを行わない。Workspace App側の権限や承認を変更しない。返却値のlocal-only・incomplete・未校正proxyを保持し、実Plus利用枠の削減とは区別する。

Appが未接続なら接続・インストールを案内する。新規MCP登録は必要ない場合があるが、接続済みであると推測しない。
