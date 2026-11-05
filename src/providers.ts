import type { InferenceProvider, Role } from "./types.ts";

export class OllamaProvider implements InferenceProvider {
  private readonly modelByRole: Record<Role, string>;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  constructor(
    modelByRole: Record<Role, string>,
    endpoint = "http://127.0.0.1:11434",
    timeoutMs = 45000
  ) {
    this.modelByRole=modelByRole;
    this.endpoint=endpoint;
    this.timeoutMs=timeoutMs;
    const endpointUrl = new URL(endpoint);
    if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(endpointUrl.hostname))
      throw new Error("Only loopback Ollama endpoints are supported");
  }
  async infer({prompt, role, maxOutputChars}: {prompt: string; role: Role; maxOutputChars: number}): Promise<string> {
    const model = this.modelByRole[role];
    if (!model) throw new Error(`model not configured for ${role}`);
    const response = await fetch(new URL("/api/generate", this.endpoint), {
      method: "POST",
      headers: {"content-type":"application/json"},
      body: JSON.stringify({model, prompt, stream:false, options:{num_predict:Math.min(2048,Math.max(128,Math.ceil(maxOutputChars*2)))}}),
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`);
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("response" in result) || typeof result.response !== "string")
      throw new Error("Ollama response missing text");
    // Keep the full bounded generation for local evidence; the engine limits the external receipt.
    return result.response;
  }
}
