import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { compact } from "../src/compress.ts";
import { calibrationKinds, calibrationText } from "./calibration-fixtures.ts";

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
    ? calibrationText(kind, split) : null;
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    const request = JSON.parse(line);
    if (request.id === undefined) continue;
    let result: unknown;
    if (request.method === "initialize") result = {
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: "synthetic-token-fixture", version: "1" },
    };
    else if (request.method === "tools/list") result = { tools: mode === "definitions" ? [fixtureTool, ...extraTools] : [fixtureTool] };
    else if (request.method === "tools/call" && request.params.name === fixtureTool.name) result = {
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
