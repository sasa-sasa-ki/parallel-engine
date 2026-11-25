import { ParallelEngine } from "./engine.ts";
import { LocalStore } from "./store.ts";
import type { InferenceProvider, Receipt, Role } from "./types.ts";
import { record } from "./usage-observation.ts";

const roles: Record<Role, string> = {
  FAST: "問いに関係する箇所を探索する。候補と根拠を返す。",
  STANDARD: "必要な条件・観測事実・例外を抽出する。",
  "CODING-SPECIALIST": "型・依存関係・実装の因果関係を解析する。",
  "REASON-REVIEW": "反証と未確認事項を探し、結論の妥当性を評価する。",
};

const format = '1行のJSONだけを返す。全フィールドの例 {"conclusion":"接続が失敗","evidence":[{"line":2,"quote":"E_CONN"}],"uncertainty":"原因は未確認","nextCheck":"接続先を確認"}。各文は30字以内。根拠は原文と完全に一致する短い引用1〜2件。追加のキー、説明、箇条書きは不要。';
type Finding = Omit<NonNullable<Receipt["specialist"]>["findings"][number], "role">;

export function validateFinding(raw: string, excerpt: string): Finding {
  let value: Record<string, unknown>;
  const text = raw.trim();
  const fenced = /^```(?:json)?\r?\n([\s\S]+)\r?\n```$/i.exec(text);
  try { value = record(JSON.parse(fenced?.[1] ?? text)); }
  catch { throw new Error("specialist output is not JSON"); }
  const boundedText = (value: unknown, max: number): value is string =>
    typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);
  const { conclusion, uncertainty, nextCheck, evidence } = value;
  if (Object.keys(value).length !== 4 || !boundedText(conclusion, 400) || !boundedText(uncertainty, 250)
    || !boundedText(nextCheck, 250) || !Array.isArray(evidence) || evidence.length < 1 || evidence.length > 3)
    throw new Error("incomplete or invalid specialist finding");
  const numbered = new Map<number, string>();
  for (const row of excerpt.split("\n")) {
    const match = /^(\d+): (.*)$/.exec(row);
    if (match) numbered.set(Number(match[1]), match[2]);
  }
  const citations = evidence.map((item: unknown) => {
    const { line, quote, ...unexpected } = record(item);
    if (Object.keys(unexpected).length || typeof line !== "number" || !Number.isSafeInteger(line)
      || !boundedText(quote, 220) || !numbered.get(line)?.includes(quote))
      throw new Error("specialist citation does not match the projected source");
    return { line, quote };
  });
  return { conclusion, evidence: citations, uncertainty, nextCheck };
}

export async function runSpecialist(input: {
  id: string; goal: string; provider: InferenceProvider; store: LocalStore; dag: boolean;
  source: { excerpt: string; evidenceRef: string; incomplete: boolean };
}): Promise<Receipt> {
  const { id, goal, store, source } = input;
  if (!source.excerpt || !/^[a-f0-9]{24}$/.test(source.evidenceRef)) throw new Error("bounded source evidence required");
  const selected: Role[] = input.dag ? ["FAST", "STANDARD", "CODING-SPECIALIST", "REASON-REVIEW"] : ["STANDARD"];
  const maxOutputChars = 1400;
  const engine = new ParallelEngine({
    inferenceSlots: 1, logicalAgents: 4, profileTokens: true,
    provider: { infer: async request => {
      const finding = validateFinding(await input.provider.infer({ ...request, maxOutputTokens: 384 }), source.excerpt);
      const checked = JSON.stringify(finding);
      if (checked.length > request.maxOutputChars) throw new Error("validated specialist finding exceeds the output budget");
      return checked;
    } },
    onCheckpoint: (steps, fingerprint) => store.checkpoint(id, steps, fingerprint),
    onEvidence: (ref, body) => store.evidence(ref, body),
  });
  const receipt = await engine.run({ id, goal, evidenceMode: "local", maxReceiptChars: 800, steps: [
    { id: "source", kind: "extract", input: source.excerpt, maxOutputChars: Math.max(40, source.excerpt.length) },
    ...selected.map((role, i) => ({ id: `role-${i + 1}`, kind: "infer" as const, role, dependsOn: ["source"],
      instruction: roles[role] + "\n" + format, maxOutputChars })),
    { id: "aggregate", kind: "merge", dependsOn: selected.map((_, i) => `role-${i + 1}`), maxOutputChars: 200 },
  ] });
  const findings = selected.flatMap((role, i) => {
    const step = receipt.steps.find(step => step.id === `role-${i + 1}`);
    return step?.ok ? [{ role, ...validateFinding(step.text, source.excerpt) }] : [];
  });
  receipt.specialist = { evidenceRef: source.evidenceRef, inputIncomplete: source.incomplete, findings };
  if (!receipt.evidenceIds.includes(source.evidenceRef)) receipt.evidenceIds.push(source.evidenceRef);
  await store.receipt(receipt);
  return receipt;
}
