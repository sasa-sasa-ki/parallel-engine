# v-c:paralell — 専用ローカル推論プロファイル（候補）

利用者の指定表記を採用する。Virtual Bridge側の正式モデルIDへの登録とは区別する。
既存v-cの最適化済み重みと、同じGateway内の単一workerを利用する。専用IDでは人格と会話記憶を注入せず、キャッシュscopeを分ける。候補の初期登録値は8,192、設定上限は65,536。実機品質を確認した範囲で使う。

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

既存 `context:call` の `delegate-profile <ref> <goal> <query>` はCPU投影から単一推論、`delegate-dag` は探索・抽出・コード解析・反証レビューの論理4役割を物理1スロットで実行する。専門候補は根拠の行ID（evidenceLines）を1〜3件選び、CPUが原文から既存receipt形式の引用を復元する。未知・重複・曖昧な行IDは拒否。引用の実在は意味判断の正しさを保証しない。CPU処理で不足すると明示された場合だけ意味判断への委譲を候補とし、B/Cの実機品質ゲートと登録条件は維持する。結果は `status <task-id>`、入力原文は `evidence <evidence-id>` で読み戻せる。参照先の完全性、根拠の有無、各stepの失敗をreceiptに残す。

専用プロファイルを候補Gatewayで試すときは専用loopbackポートと `--parallel-specialist` を使う。稼働中GPUの状態と既存Gatewayの待機を事前に照合し、同時推論は1で開始する。通常利用への登録は品質・資源Gateに従う。

## MCP候補

PARALLEL_SOURCE_ROOT に許可済みの単一ルートを指定して `node src/mcp-stdio.ts`。
context（局所取得・差分照合・圧縮・証拠再取得）とdelegate（単一推論・短文receipt）の2ツール。
外部公開MCP、作業場横断アダプタ、認証・利用者分離・保持期限・実機E2Eは別途検証。現状はローカルstdioのみ。
正本のリビジョンはlocal-onlyであり、remote main・憲章の確認を代替しない。

## 2026-11-24 初動の実測

- 本番 Gateway 8766 の health/models に HTTP 200。v-c:dev-0.0 の公開上限は 65,536。128K高速化の本番反映記録は別作業の release plan にあり、128K上限昇格は未了。
- 合成ログの実Gateway推論試行は HTTP 503、failed receipt。推論品質合格ではない。原因は実際の応答コード・GPU等を再照合する。本番停止・上限設定・他モデルの変更は行っていない。
- 合成15課題（ログ/コード/文書各5件）のraw payload vs full JSON response比較で marker 15/15、未校正proxy中央値92.3%削減、最小77.8%。High利用枠や15課題の実品質比較を意味しない。


## 0.3.1 短期委任候補（2026-11-26）

line-judgment-v1 は supported / insufficient、結論、不足・反証、根拠行ID、追加確認候補、次の確認を返す。引用はCPUで復元し、根拠不足は未完了。意味判断は未検証のまま明示する。単一役割が既定、DAGは独立する2役割を明示。CLI: context:call delegate-dag <ref> <goal> <query> <maxChars> '["CODING-SPECIALIST","REASON-REVIEW"]'。旧0.3.0のC=4役割の実測は6aab008に固定し、この候補で旧ベンチをそのまま再実行して同条件としない。

意味判断の候補評価: (1) 承認例外と現状態から再試行可否、(2) コード分岐と観測結果の因果、(3) 矛盾する記録と反証、(4) 必須条件がない場合の判断保留。各課題で結論・必須根拠・否定条件・未確認事項を独立採点。CPUのみの形式テストは実モデル品質の証明ではない。8/16/32/64Kの同一入力比較では正確なtoken count、同一出力予算、cold/warm、prefill/decode、VRAM、根拠/品質、取消と復旧を測る。8K通常、32K候補、64K例外。上限変更だけではVRAM削減を主張しない。品質ゲート後に登録判断する。
