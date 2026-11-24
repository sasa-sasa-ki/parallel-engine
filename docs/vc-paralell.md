# v-c:paralell — 専用ローカル推論プロファイル（候補）

利用者の指定表記を採用する。Virtual Bridge側の正式モデルIDへの登録とは区別する。
既存v-cの128K高速化を再利用し、重み・KV・Gatewayを複製しない。既存の作業中ブランチや本番設定を変更しない。
初期は単一の専用system promptと明示したGateway model IDを使い、専用学習は後で分離した候補として検証する。

## 役割と教育

- High: 利用者との対話、設計、実装方針・重要な変更の判断、最終評価。
- v-c:paralell: 大量のローカル資料、差分・ログ・実装候補の読み取りと分析。結論・根拠・不確実性・次の検証を返す。実行結果を捏造しない。
- 決定的な抽出・集計はNode.js側が優先。実際のファイル/Git/CI操作は既存作業場コア契約を経由。推論から直接実行しない。
- 教育: 自作の合成障害/コード/日本語仕様、利用許諾のある公開資料、実行結果で検証した根拠ラベルを使用。第三者モデル出力の無断蒸留・無断での会話原文学習はしない。
- 評価: 15課題を固定、根拠行の一致・重大欠落ゼロ・失敗を成功扱いしない・日本語読みやすさ・速度/VRAMを記録。8/32/64/128Kは別測定、検証済み上限だけを使用。
- 既存v-cを上書きせず、専用候補は評価後に明示的に選択・切戻し可能とする。未登録IDや128K本番到達を主張しない。

## 接続

Gatewayの既存 /v1/chat/completions を明示的なloopback URLと実在モデルIDで利用。
PARALLEL_BRIDGE_MODEL が未設定なら推論を無効化。PARALLEL_BRIDGE_URL と PARALLEL_BRIDGE_TOKEN は任意。tokenは環境からのみ。
Gateway停止やエラー、出力途切れで他providerや有料APIに自動fallbackしない。

## MCP候補

PARALLEL_SOURCE_ROOT に許可済みの単一ルートを指定して `node src/mcp-stdio.ts`。
context（局所取得・差分照合・圧縮・証拠再取得）とdelegate（単一推論・短文receipt）の2ツール。
外部公開MCP、作業場横断アダプタ、認証・利用者分離・保持期限・実機E2Eは別途検証。現状はローカルstdioのみ。
正本のリビジョンはlocal-onlyであり、remote main・憲章の確認を代替しない。

## 2026-11-24 初動の実測

- 本番 Gateway 8766 の health/models に HTTP 200。v-c:dev-0.0 の公開上限は 65,536。128K高速化の本番反映記録は別作業の release plan にあり、128K上限昇格は未了。
- 合成ログの実Gateway推論試行は HTTP 503、failed receipt。推論品質合格ではない。原因は実際の応答コード・GPU等を再照合する。本番停止・上限設定・他モデルの変更は行っていない。
- 合成15課題（ログ/コード/文書各5件）のraw payload vs full JSON response比較で marker 15/15、未校正proxy中央値92.3%削減、最小77.8%。High利用枠や15課題の実品質比較を意味しない。
