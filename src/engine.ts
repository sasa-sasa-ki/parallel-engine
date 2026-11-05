import { compact, evidenceId, limit } from "./compress.ts";
import type { EngineOptions, Receipt, Role, StepOutput, StepSpec, WorkPacket } from "./types.ts";

const VALID_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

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

class Semaphore {
  private active = 0;
  private pending: Array<() => void> = [];
  private readonly slots: number;
  constructor(slots: number) { this.slots = slots; }
  async use<T>(action: () => Promise<T>): Promise<T> {
    if (this.active >= this.slots) await new Promise<void>(resolve => this.pending.push(resolve));
    this.active++;
    try { return await action(); }
    finally {
      this.active--;
      this.pending.shift()?.();
    }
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

  async run(packet: WorkPacket): Promise<Receipt> {
    validatePacket(packet);
    const started = performance.now();
    const complete = new Map<string, StepOutput>();
    const left = new Map(packet.steps.map(s=>[s.id,s]));
    let inputChars = 0;
    while (left.size) {
      const ready = [...left.values()].filter(step=>(step.dependsOn || []).every(dep=>complete.has(dep))).slice(0,this.logicalAgents);
      if (!ready.length) throw new Error("DAG scheduling blocked");
      const results = await Promise.all(ready.map(async step => {
        const deps = (step.dependsOn || []).map(id=>complete.get(id)!);
        const maxChars = step.maxOutputChars ?? 450;
        const input = [step.input || "",...deps.map(x=>x.text)].filter(Boolean).join("\n");
        inputChars += input.length;
        if (deps.some(x=>!x.ok)) return {id:step.id,ok:false,text:"",originalChars:0,error:"dependency failed"} satisfies StepOutput;
        try {
          let full: string;
          if (step.kind === "extract") full = compact(input, maxChars);
          else if (step.kind === "merge") full = compact(deps.map(x=>`[${x.id}] ${x.text}`).join("\n"),maxChars);
          else {
            if (!this.options.provider) throw new Error("local provider not configured");
            const prompt = [packet.goal,step.instruction || "", input].filter(Boolean).join("\n\n");
            inputChars += prompt.length - input.length;
            full = await this.inference.use(() => this.options.provider!.infer({prompt,role:step.role as Role,maxOutputChars:maxChars}));
          }
          const originalChars = full.length;
          const text = limit(full, maxChars);
          const id = evidenceId(`${packet.id}/${step.id}/${input}`);
          if (packet.evidenceMode === "local" && this.options.onEvidence) {
            await this.options.onEvidence(id,input);
          }
          return {id:step.id,ok:true,text,evidenceId:packet.evidenceMode==="local"?id:undefined,originalChars} satisfies StepOutput;
        } catch (error) {
          return {id:step.id,ok:false,text:"",originalChars:0,error:limit(String(error),200)} satisfies StepOutput;
        }
      }));
      for (const result of results) { complete.set(result.id,result); left.delete(result.id); }
      await this.options.onCheckpoint?.([...complete.values()]);
    }
    const steps = packet.steps.map(x=>complete.get(x.id)!);
    const completed = steps.filter(s=>s.ok).map(s=>s.id);
    const failed = steps.filter(s=>!s.ok).map(s=>s.id);
    const status = failed.length===0?"completed":completed.length?"partial":"failed";
    const outputLimit = packet.maxReceiptChars ?? 1300;
    const relevant = steps.filter(s=>s.ok && !packet.steps.some(t=>(t.dependsOn||[]).includes(s.id)));
    const failures = steps.filter(s=>!s.ok);
    const summary = limit([ ...relevant.map(x=>`[${x.id}] ${x.text}`), ...failures.map(x=>`[${x.id}] FAILED ${x.error}`) ].join("\n"),outputLimit);
    return {
      packetId:packet.id,status,summary,completed,failed,steps,
      evidenceIds:steps.flatMap(s=>s.evidenceId?[s.evidenceId]:[]),
      inputChars,returnedChars:summary.length,
      estimatedInputTokens:Math.ceil(inputChars/4),
      estimatedReturnedTokens:Math.ceil(summary.length/4),
      durationMs:Math.round(performance.now()-started)
    };
  }
}
