---
name: token-compression
description: Plus / Highの通常会話・設計・実装を維持し、大きな資料やログの取得を既存Workspace App経由でローカルPCに委譲するときに使用する。
---

# Token Compression

Highが対話・設計・実装・最終判断を担う。短い会話では呼び出さない。正本の現行憲章と対象authorityを確認する既存手順を維持し、キャッシュを正本と見なさない。

既存Workspace Appの `project.run` 契約を確認し、workspace `parallel-engine`、script `context:call`、args配列で下記の固定操作を利用する。現在の読み取り範囲はこのrepositoryのみ。

- `["project","README.md","MCP","600"]`: 関連行と根拠ID。
- `["revision","README.md","<取得済みSHA256>"]`: 同一revisionの照合。以前の本文が会話にない場合は省略しない。
- `["diagnostics","<承認済み相対ファイル>","1000"]`: PCでエラーを抽出。原文は根拠IDで再取得可能。
- `["evidence","<返却済みID>","0","1200"]`: 必要な範囲だけ再取得。
- `["status","<返却済みtask ID>"]`: 保存済み結果。

専用v-cへのdelegateはGateway実機品質確認と並行GPU作業との調整が済むまで通常運用に含めない。外部有料APIや任意シェルへのfallbackを行わない。Workspace App側の権限や承認を変更しない。返却値のlocal-only・incomplete・未校正proxyを保持し、実Plus利用枠の削減とは区別する。

Appが未接続なら接続・インストールを案内する。新規MCP登録は必要ない場合があるが、接続済みであると推測しない。
