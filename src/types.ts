export type StepKind = "extract" | "infer" | "merge";
export type Role = "FAST" | "STANDARD" | "CODING-SPECIALIST" | "REASON-REVIEW";
export const specialistRoles = ["FAST", "STANDARD", "CODING-SPECIALIST", "REASON-REVIEW"] as const satisfies readonly Role[];
export const specialistInferenceDeadlineMs = 45_000;

export interface StepSpec {
  id: string;
  kind: StepKind;
  role?: Role;
  input?: string;
  inputRef?: string;
  instruction?: string;
  dependsOn?: string[];
  maxOutputChars?: number;
}
export interface WorkPacket {
  id: string;
  goal: string;
  steps: StepSpec[];
  maxReceiptChars?: number;
  evidenceMode?: "none" | "local";
}
export interface StepOutput {
  id: string;
  ok: boolean;
  text: string;
  evidenceId?: string;
  outputEvidenceId?: string;
  sourceDigest?: string;
  originalChars: number;
  error?: string;
}
export interface Receipt {
  packetId: string;
  status: "completed" | "partial" | "failed";
  summary: string;
  completed: string[];
  failed: string[];
  steps: StepOutput[];
  evidenceIds: string[];
  inputChars: number;
  returnedChars: number;
  estimatedInputTokens: number;
  estimatedReturnedTokens: number;
  tokenEstimateMethod?: "language-aware-uncalibrated-v1";
  tokenProfile?: {
    scope: "local-processing";
    processedInputBytes: number;
    estimatedProcessedInputTokens: number;
    renderedSummaryBytes: number;
    estimatedRenderedSummaryTokens: number;
    inputMetricsPartial: boolean;
  };
  durationMs: number;
  resumed?: boolean;
  inputMetricsPartial?: boolean;
  specialist?: {
    evidenceRef: string;
    inputIncomplete: boolean;
    protocol?: "line-judgment-v1";
    roles?: Role[];
    semanticValidation?: "unverified";
    legacySummary?: true;
    inference?: {
      requests: number;
      promptBytes: number;
      estimatedPromptTokens: number;
      tokenEstimateMethod: "language-aware-uncalibrated-v1";
      measuredTokens: null;
    };
    findings: Array<{ role: Role; conclusion: string; evidence: Array<{ line: number; quote: string }>;
      uncertainty: string; nextCheck: string; judgment?: "supported" | "insufficient"; candidateLines?: number[] }>;
  };
}
export interface InferenceProvider {
  infer(input: { prompt: string; role: Role; maxOutputChars: number; maxOutputTokens?: number; signal?: AbortSignal }): Promise<string>;
}
export interface EngineOptions {
  inferenceSlots?: number;
  logicalAgents?: number;
  profileTokens?: boolean;
  provider?: InferenceProvider;
  resolveInput?: (ref: string) => Promise<string>;
  onCheckpoint?: (completed: StepOutput[], fingerprint: string) => Promise<void>;
  onEvidence?: (id: string, content: string) => Promise<void>;
}
