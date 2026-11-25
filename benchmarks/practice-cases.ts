// Two independently graded fields per case. Sources are synthetic and safe to submit.
export const definitions = [
  ["DOC-01", "最初の障害のソース位置とエラーコード", "WARN recovered misc.ts:80 code=R42", "ERROR first src/gate.ts:14 E_TIMEOUT", "src/gate.ts:14", "E_TIMEOUT"],
  ["DOC-02", "採択した計画IDと未決事項ID", "Decision adopted plan-v4", "Decision pending retention-period", "plan-v4", "retention-period"],
  ["DOC-03", "FAQの正式設定値と例外条件", "FAQ keep mode=manual", "FAQ exception sandbox-preview", "mode=manual", "sandbox-preview"],
  ["DOC-04", "削除されたAPIと代替API", "Breaking removed startBatch", "Breaking replacement submitBatch", "startBatch", "submitBatch"],
  ["DOC-05", "仕様AとBの保持日数の根拠", "Retention specA#2=30d", "Retention specB#4=45d", "specA#2=30d", "specB#4=45d"],
  ["CODE-01", "TS型エラーの位置と期待型", "TS2322 actual null src/types.ts:19", "TS2322 expected TaskId", "src/types.ts:19", "TaskId"],
  ["CODE-02", "変更されたAstro入口とVue子コンポーネント", "Affected route src/pages/index.astro", "Affected component src/components/Status.vue", "src/pages/index.astro", "src/components/Status.vue"],
  ["CODE-03", "互換性を失ったシンボルと旧仕様のテスト", "Compatibility removed readLegacy", "Compatibility missing tests/legacy.test.ts", "readLegacy", "tests/legacy.test.ts"],
  ["CODE-04", "失敗の根本共通原因と個別失敗ID", "Failure root cause ECONNREFUSED", "Failure downstream suite-52", "ECONNREFUSED", "suite-52"],
  ["CODE-05", "npm更新で失われる設定項目と移行先設定", "Migration removed legacyMode", "Migration use mode.strategy", "legacyMode", "mode.strategy"],
  ["OPS-01", "デプロイの失敗ホストと拒否理由", "Deploy failure deploy-03", "Deploy error E_CERT_EXPIRED", "deploy-03", "E_CERT_EXPIRED"],
  ["OPS-02", "完了したIDと実行中のID", "Receipt completed job-170", "Receipt running job-179", "job-170", "job-179"],
  ["OPS-03", "同時推論の上限設定と対象GPU", "Schedule concurrent=2", "Schedule restricted GPU-1", "concurrent=2", "GPU-1"],
  ["OPS-04", "先に完了すべき工程と後続工程", "Dependency edge prepare-index -> verify-release", "Dependency constraint finish is required", "prepare-index", "verify-release"],
  ["OPS-05", "未完了の受入要求と承認必須項目", "Acceptance open REQ-017", "Acceptance approval required SCOPE-03", "REQ-017", "SCOPE-03"],
] as const;

