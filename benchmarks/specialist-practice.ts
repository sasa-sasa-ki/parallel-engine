import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ContextEngine } from "../src/context.ts";
import { runSpecialist } from "../src/specialist.ts";
import { LocalStore } from "../src/store.ts";
import type { InferenceProvider } from "../src/types.ts";
import { definitions } from "./practice-cases.ts";

const practical = {
  "DOC-05": { ref: "docs/safe-landing.md", query: "Emergency Full",
    question: "EmergencyとFullの予備量を、その順に原文どおり特定する。", expected: ["4,000", "40,000"] },
  "CODE-05": { ref: "src/bridge-provider.ts", query: "127.0.0.1 AbortSignal.any",
    question: "IPv4ループバックと外部取消・時間制限を合成するAPIを、その順に原文どおり特定する。", expected: ["127.0.0.1", "AbortSignal.any"] },
  "OPS-05": { ref: "docs/vc-paralell.md", query: "PARALLEL_BRIDGE_MODEL PARALLEL_BRIDGE_URL",
    question: "明示モデルIDとGateway URLの環境変数を、その順に原文どおり特定する。", expected: ["PARALLEL_BRIDGE_MODEL", "PARALLEL_BRIDGE_URL"] },
};

type Mode = "D" | "A" | "B" | "C";
export type PracticeCase = { id: string; question: string; expected: readonly string[]; practical: boolean };

export async function compareSpecialist(input: {
  root: string; state: string; provider: InferenceProvider;
  beforeCase: () => Promise<void>;
  onCase: (value: unknown) => void;
}) {
  const store = new LocalStore(input.state);
  const context = new ContextEngine(input.root, store);
  const corpus: PracticeCase[] = [];
  const proposed: Record<Mode, string[]> = { D: [], A: [], B: [], C: [] };
  for (const [id, question, first, second, ...expected] of definitions) {
    await input.beforeCase();
    const local = practical[id as keyof typeof practical];
    const filler = Array.from({ length: 80 }, (_, i) => `記録${i + 1}: 一般状態の監視は完了し、追加の操作を必要としません。`);
    const source = local ? await readFile(join(input.root, local.ref), "utf8")
      : [...filler.slice(0, 20), first, ...filler.slice(20, 55), second, ...filler.slice(55)].join("\n");
    const task = { id, question: local?.question ?? question, expected: local?.expected ?? expected, practical: !!local };
    const header = task.id + " | " + task.question + "\n";
    const start = performance.now();
    const a = await context.projectText({ ref: local?.ref ?? `${id}.txt`,
      query: local?.query ?? (id === "DOC-01" ? "WARN ERROR" : first.split(" ")[0]), maxChars: local ? 1500 : 700 }, source);
    if (!("excerpt" in a) || !a.excerpt || !a.evidenceRef || a.incomplete === undefined)
      throw new Error("fixture projection unavailable at " + id);
    const projectMs = Math.round(performance.now() - start);
    const data: Record<Mode, string> = { D: source, A: a.excerpt, B: "", C: "" };
    const steps: Array<{ mode: "B" | "C"; durationMs: number; errors: string[] }> = [];
    for (const mode of ["B", "C"] as const) {
      const result = await runSpecialist({ id: `practice-${id}-${mode}`, goal: task.question,
        provider: input.provider, store, dag: mode === "C",
        source: { excerpt: a.excerpt, evidenceRef: a.evidenceRef, incomplete: a.incomplete } });
      // Return grounded findings and original source ID. Missing findings stay missing in the comparison.
      data[mode] = JSON.stringify(result.specialist);
      steps.push({ mode, durationMs: result.durationMs, errors: result.steps.flatMap(step => step.error ? [step.error] : []) });
    }
    const summary = (Object.keys(data) as Mode[]).map(mode => {
      proposed[mode].push(header + data[mode]);
      return { mode, payloadBytes: Buffer.byteLength(data[mode]),
        missing: task.expected.filter(item => !data[mode].includes(item)).length };
    });
    corpus.push(task);
    input.onCase({ id, practical: task.practical, projectMs, summary, steps });
  }
  return { corpus, proposed };
}
