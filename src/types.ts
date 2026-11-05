export type StepKind = "extract" | "infer" | "merge";
export type Role = "FAST" | "STANDARD" | "CODING-SPECIALIST" | "REASON-REVIEW";

export interface StepSpec {
  id: string;
  kind: StepKind;
  role?: Role;
  input?: string;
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
  durationMs: number;
}
export interface InferenceProvider {
  infer(input: { prompt: string; role: Role; maxOutputChars: number }): Promise<string>;
}
export interface EngineOptions {
  inferenceSlots?: number;
  logicalAgents?: number;
  provider?: InferenceProvider;
  onCheckpoint?: (completed: StepOutput[]) => Promise<void>;
  onEvidence?: (id: string, content: string) => Promise<void>;
}
