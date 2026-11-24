import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { compact, evidenceId } from "../src/compress.ts";
import { ContextEngine } from "../src/context.ts";
import { LocalStore } from "../src/store.ts";
import { runRecipe } from "../src/workflow-recipe.ts";
import { calibrationKinds, calibrationText } from "./calibration-fixtures.ts";
import { expandedSamples } from "./calibration-expanded.ts";

export const answer = "ORBIT-42 | ERROR config.ts:17 | 承認待ち";
export const critical = "case=ORBIT-42\nERROR config.ts:17\n状態=承認待ち";
export const raw = [
  ...Array.from({ length: 160 }, () => "INFO worker: diagnostic polling successful; no state change"),
  critical,
  ...Array.from({ length: 120 }, () => "INFO worker: hydration completed; no state change"),
].join("\n");
export const projected = compact(raw, 350);
export const historic = Array.from({ length: 60 }, (_, i) =>
  `過去の作業 ${i}: 完了済みの一般的な運用履歴。現在のケースには使用しない。`).join("\n");
export const memory = Array.from({ length: 60 }, (_, i) =>
  `参考設定 ${i}: 確定した情報だけ使用し、関係のない過去の設定を回答しない。`).join("\n");
export const fixtureTool = {
  name: "read_case", description: "Read the synthetic current case. Empty arguments.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};
const guide = "Runtime handbook, §4: require owner approval before a second attempt. Do not stop the shared worker.";
const runStatus = "CI receipt: case ORBIT-42, job UNIT-41, state failed, code E_CONFIG.";
const workflowTool = { ...fixtureTool, description: "Read guide, run, or both in bundle.",
  inputSchema: { type: "object", properties: { ref: { enum: ["guide", "run", "bundle"] } }, required: ["ref"], additionalProperties: false } };
export const compoundSources = {
  guide: guide + "\n" + Array.from({ length: 105 }, (_, i) => "INFO archived guide checklist entry " + i + " reviewed.").join("\n"),
  run: runStatus + "\n" + Array.from({ length: 105 }, (_, i) => "INFO worker replay health sample " + i + " unchanged.").join("\n"),
};
export const compoundEvidence = Object.values(compoundSources).map(evidenceId);
export const compoundRefs = ["guide", "run", "bundle", "recipe"];
export const compoundTool = { ...workflowTool, description: "Read synthetic guide, run, bundle, or recipe.",
  inputSchema: { ...workflowTool.inputSchema, properties: { ref: { enum: compoundRefs } } } };
export const extraTools = Array.from({ length: 12 }, (_, i) => ({
  name: `unused_reference_${i}`,
  description: `Synthetic unrelated archive ${i}. These references do not describe the current case.`,
  inputSchema: { type: "object", properties: { ref: {
    type: "string", description: "A stable synthetic archive key identifying a prior unrelated task.",
  } }, required: ["ref"], additionalProperties: false },
}));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  const [operation, split, contentKind] = mode?.split(":") ?? [];
  const kind = calibrationKinds.find(value => value === contentKind);
  const calibration = operation === "calibration" && kind && (split === "fit" || split === "holdout")
    ? calibrationText(kind, split)
    : operation === "calibration-expanded" && Object.hasOwn(expandedSamples, contentKind)
      ? expandedSamples[contentKind][Number(split)] : null;
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    const request = JSON.parse(line);
    if (request.id === undefined) continue;
    let result: unknown;
    if (request.method === "initialize") result = {
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: "synthetic-token-fixture", version: "1" },
    };
    else if (request.method === "tools/list") result = {
      tools: operation === "compound" ? [compoundTool] : mode === "workflow" ? [workflowTool] : mode === "definitions" ? [fixtureTool, ...extraTools] : [fixtureTool],
    };
    else if (request.method === "tools/call" && request.params.name === fixtureTool.name && operation === "compound") {
      const ref = request.params.arguments?.ref;
      const expected = contentKind === "recipe" ? ["recipe"] : contentKind === "batch" ? ["bundle"] : ["guide", "run"];
      let text: string | null = null;
      if (expected.includes(ref)) {
        if (ref === "recipe") {
          const store = new LocalStore();
          const receipt = await runRecipe(new ContextEngine(process.cwd(), store), store, "select-files",
            JSON.stringify([{ ref: "guide.txt", query: "approval" }, { ref: "run.txt", query: "E_CONFIG" }]));
          const { durationMs, ...stable } = receipt;
          text = JSON.stringify(stable);
        } else {
          const keys: (keyof typeof compoundSources)[] = ref === "bundle" ? ["guide", "run"] : [ref];
          text = keys.map(key => {
            const source = compoundSources[key];
            return evidenceId(source) + "\n" + (split === "compressed" ? compact(source, 500) : source);
          }).join("\n\n");
        }
      }
      result = text === null ? { isError: true, content: [{ type: "text", text: "unexpected synthetic read" }] }
        : { content: [{ type: "text", text }] };
    }
    else if (request.method === "tools/call" && request.params.name === fixtureTool.name && mode === "workflow") {
      const ref = request.params.arguments?.ref;
      const content = ref === "guide" ? guide : ref === "run" ? runStatus : ref === "bundle" ? guide + "\n" + runStatus : null;
      result = content ? { content: [{ type: "text", text: content }] }
        : { isError: true, content: [{ type: "text", text: "unknown synthetic reference" }] };
    } else if (request.method === "tools/call" && request.params.name === fixtureTool.name) result = {
      content: [{ type: "text", text: (mode === "raw" ? raw : mode === "compressed" ? projected : critical)
        + (calibration ? `\n${calibration}` : "") }],
    };
    else if (request.method === "ping") result = {};
    else {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Unsupported fixture operation" } }));
      continue;
    }
    console.log(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  }
}
