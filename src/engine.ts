import { compact, evidenceId, limit } from "./compress.ts";
import { createHash } from "node:crypto";
import { estimateTokenProxy } from "./tokens.ts";
import { measureText } from "./token-profiler.ts";
import type { EngineOptions, Receipt, Role, StepOutput, StepSpec, WorkPacket } from "./types.ts";

const VALID_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export function packetFingerprint(packet: WorkPacket): string {
  return createHash("sha256").update(JSON.stringify(packet)).digest("hex");
}

export function validatePacket(packet: WorkPacket): void {
  if (!packet || !VALID_ID.test(packet.id) || !packet.goal || !Array.isArray(packet.steps))
    throw new Error("invalid packet metadata");
  if (packet.steps.length < 1 || packet.steps.length > 24) throw new Error("steps must be 1..24");
  const steps = new Map<string, StepSpec>();
  for (const step of packet.steps) {
    if (!step || !VALID_ID.test(step.id) || !["extract","infer","merge"].includes(step.kind))
      throw new Error("invalid step");
    if (steps.has(step.id)) throw new Error("duplicate step id");
    if (step.maxOutputChars !== undefined && (!Number.isInteger(step.maxOutputChars) || step.maxOutputChars < 40 || step.maxOutputChars > 4000))
      throw new Error("maxOutputChars outside 40..4000");
    if (typeof step.input === "string" && step.input.length > 400000) throw new Error("step input too large");
    if (step.input !== undefined && step.inputRef !== undefined) throw new Error("input and inputRef cannot coexist");
    if (step.inputRef !== undefined && (typeof step.inputRef !== "string" || !/^[^\\\\:\\0]+$/.test(step.inputRef) || step.inputRef.startsWith("/") || step.inputRef.split(/[\\\\/]/).some(segment => segment === ".." || segment === "." || segment === "")))
      throw new Error("invalid inputRef");
    if (step.kind === "infer" && !["FAST","STANDARD","CODING-SPECIALIST","REASON-REVIEW"].includes(step.role || ""))
      throw new Error("infer requires a known role");
    steps.set(step.id, step);
  }
  const visited = new Set<string>(), active = new Set<string>();
  const dfs = (id: string): void => {
    if (active.has(id)) throw new Error("cyclic dependency");
    if (visited.has(id)) return;
    const step = steps.get(id);
    if (!step) throw new Error(`unknown dependency: ${id}`);
    active.add(id);
    for (const dep of step.dependsOn || []) dfs(dep);
    active.delete(id);
    visited.add(id);
  };
  for (const step of packet.steps) dfs(step.id);
  if (packet.maxReceiptChars !== undefined && (!Number.isInteger(packet.maxReceiptChars) || packet.maxReceiptChars < 120 || packet.maxReceiptChars > 6000))
    throw new Error("maxReceiptChars outside 120..6000");
  if (packet.evidenceMode && !["none","local"].includes(packet.evidenceMode))
    throw new Error("invalid evidenceMode");
}

export class Semaphore {
  private active = 0;
  private readonly pending: Array<() => void> = [];
  constructor(privateSlots: number) {
    if (!Number.isInteger(privateSlots) || privateSlots < 1) throw new Error("invalid semaphore capacity");
    this.capacity = privateSlots;
  }
  private readonly capacity: number;
  private async acquire(): Promise<void> {
    if (this.active < this.capacity && this.pending.length === 0) {
      this.active++;
      return;
    }
    // Ownership is transferred at release time, not reallocated on wake-up.
    await new Promise<void>(resolve => this.pending.push(resolve));
  }
  private release(): void {
    const next = this.pending.shift();
    if (next) next(); // reserved slot remains counted as active
    else this.active--;
  }
  async use<T>(action: () => Promise<T>): Promise<T> {
    await this.acquire();
    try { return await action(); }
    finally { this.release(); }
  }
}

export class ParallelEngine {
  private readonly inference: Semaphore;
  private readonly logicalAgents: number;
  private readonly options: EngineOptions;
  constructor(options: EngineOptions = {}) {
    this.options = options;
    const slots = options.inferenceSlots ?? 2;
    const agents = options.logicalAgents ?? 8;
    if (!Number.isInteger(slots) || slots < 1 || slots > 2 || !Number.isInteger(agents) || agents < 1 || agents > 24)
      throw new Error("invalid concurrency policy");
    this.inference = new Semaphore(slots);
    this.logicalAgents = agents;
  }

  async run(packet: WorkPacket, recovered: StepOutput[] = []): Promise<Receipt> {
    validatePacket(packet);
    const fingerprint = packetFingerprint(packet);
    const started = performance.now();
    const complete = new Map<string, StepOutput>();
    const byId = new Map(packet.steps.map(s=>[s.id,s]));
    for (const item of recovered) {
      if(!item || !byId.has(item.id) || item.ok !== true || complete.has(item.id))
        throw new Error("invalid resume checkpoint; only successful known steps can be reused");
      complete.set(item.id,item);
    }
    for(const id of complete.keys()) {
      const step=byId.get(id)!;
      if ((step.dependsOn||[]).some(dep=>!complete.has(dep))) throw new Error("inconsistent resumed dependencies");
      if (step.inputRef !== undefined) {
        if(!this.options.resolveInput || !complete.get(id)?.sourceDigest)
          throw new Error("resume requires source verification");
        const source = await this.options.resolveInput(step.inputRef);
        if (evidenceId(source)!==complete.get(id)!.sourceDigest)
          throw new Error("source changed since checkpoint; resume denied");
      }
    }
    const left = new Map(packet.steps.filter(s=>!complete.has(s.id)).map(s=>[s.id,s]));
    let inputChars = 0;
    let inputTokenProxy = 0;
    let inputBytes = 0;
    const recordInput = (text: string) => {
      inputChars += text.length;
      if (this.options.profileTokens) {
        const metrics = measureText(text);
        inputTokenProxy += metrics.tokens;
        inputBytes += metrics.bytes;
      } else inputTokenProxy += estimateTokenProxy(text).tokens;
    };
    const execute = async (step: StepSpec): Promise<StepOutput> => {
        const deps = (step.dependsOn || []).map(id=>complete.get(id)!);
        const maxChars = step.maxOutputChars ?? 450;
        if (deps.some(x=>!x.ok)) return {id:step.id,ok:false,text:"",originalChars:0,error:"dependency failed"} satisfies StepOutput;
        try {
          let sourceText = step.input || "";
          if (step.inputRef !== undefined) {
            if (!this.options.resolveInput) throw new Error("source resolver not configured");
            sourceText = await this.options.resolveInput(step.inputRef);
            if (sourceText.length > 400000) throw new Error("resolved input too large");
          }
          const sourceDigest=step.inputRef!==undefined?evidenceId(sourceText):undefined;
          const input = [sourceText,...deps.map(x=>x.text)].filter(Boolean).join("\n");
          let full: string;
          if (step.kind === "infer" && this.options.provider) {
            const prompt = [packet.goal,step.instruction || "", input].filter(Boolean).join("\n\n");
            recordInput(prompt);
            full = await this.inference.use(() => this.options.provider!.infer({prompt,role:step.role as Role,maxOutputChars:maxChars}));
          } else {
            recordInput(input);
            if (step.kind === "infer") throw new Error("local provider not configured");
            full = compact(step.kind === "extract" ? input : [step.instruction || "", input].filter(Boolean).join("\n"), maxChars);
          }
          const originalChars = full.length;
          const text = limit(full, maxChars);
          const id = evidenceId(`${packet.id}/${step.id}/${input}`);
          let outputEvidenceId: string | undefined;
          if (packet.evidenceMode === "local" && this.options.onEvidence) {
            await this.options.onEvidence(id,input);
            if (full.length > text.length) {
              outputEvidenceId = evidenceId(`${packet.id}/${step.id}/output/${full}`);
              await this.options.onEvidence(outputEvidenceId,full);
            }
          }
          return {id:step.id,ok:true,text,evidenceId:packet.evidenceMode==="local"&&this.options.onEvidence?id:undefined,outputEvidenceId,originalChars,sourceDigest} satisfies StepOutput;
        } catch (error) {
          return {id:step.id,ok:false,text:"",originalChars:0,error:limit(String(error),200)} satisfies StepOutput;
        }
    };
    // As soon as a step finishes, its dependents can begin. Do not wait for
    // unrelated slow inference tasks in the same wave.
    const inFlight = new Map<string, Promise<StepOutput>>();
    while (left.size || inFlight.size) {
      for (const step of [...left.values()]) {
        if (inFlight.size >= this.logicalAgents) break;
        if ((step.dependsOn || []).every(dep=>complete.has(dep))) {
          left.delete(step.id);
          inFlight.set(step.id,execute(step));
        }
      }
      if (!inFlight.size) throw new Error("DAG scheduling blocked");
      const result = await Promise.race(inFlight.values());
      inFlight.delete(result.id);
      complete.set(result.id,result);
      await this.options.onCheckpoint?.([...complete.values()],fingerprint);
    }
    const steps = packet.steps.map(x=>complete.get(x.id)!);
    const completed = steps.filter(s=>s.ok).map(s=>s.id);
    const failed = steps.filter(s=>!s.ok).map(s=>s.id);
    const status = failed.length===0?"completed":completed.length?"partial":"failed";
    const outputLimit = packet.maxReceiptChars ?? 1300;
    const relevant = steps.filter(s=>s.ok && !packet.steps.some(t=>(t.dependsOn||[]).includes(s.id)));
    const failures = steps.filter(s=>!s.ok);
    const summary = limit([ ...relevant.map(x=>`[${x.id}] ${x.text}`), ...failures.map(x=>`[${x.id}] FAILED ${x.error}`) ].join("\n"),outputLimit);
    const summaryEstimate = estimateTokenProxy(summary);
    return {
      packetId:packet.id,status,summary,completed,failed,steps,
      evidenceIds:steps.flatMap(s=>[s.evidenceId,s.outputEvidenceId].filter((id):id is string=>!!id)),
      inputChars,returnedChars:summary.length,
      estimatedInputTokens:Math.max(0,Math.ceil(inputTokenProxy)),
      tokenEstimateMethod:summaryEstimate.method,
      estimatedReturnedTokens:summaryEstimate.tokens,
      ...(this.options.profileTokens ? {tokenProfile: {
        scope:"local-processing" as const,
        processedInputBytes:inputBytes, estimatedProcessedInputTokens:inputTokenProxy,
        renderedSummaryBytes:Buffer.byteLength(summary), estimatedRenderedSummaryTokens:summaryEstimate.tokens,
        inputMetricsPartial:recovered.length>0,
      }} : {}),
      durationMs:Math.round(performance.now()-started),
      resumed:recovered.length>0,
      inputMetricsPartial:recovered.length>0
    };
  }
}
