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
- revision <相対ref> <sha256>
- diagnostics <相対ref> [maxChars]
- evidence <id> [offset] [count]
- status <id>
- delegate <相対ref> <goal> [maxChars] — Gatewayが明示設定され、並行GPU作業に支障がない場合のみ

初期の読取rootはparallel-engineのみ。任意の別workspace・秘密ファイル・外部ネットワークを追加しない。正本の権威確認は従来経路を維持。
Plugin packageは既存の登録済みWorkspace Appをbindする薄いworkflow/skillとし、server実装を同梱しない。
この経路は専用のcontext/delegateツールを新規登録するものではない。専用tool surfaceは後日正式なWorkspace App gateway/registry接続が確認できた場合に採用する。
Plugin発行とユーザーの初回Install/接続承認を区別する。デスクトップ専用stdioは任意経路のまま。
ClaudeのBridge App/Engine最適化が並行するため、そのcheckout・GPU・本番設定を変更しない。
