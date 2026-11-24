import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Receipt, StepOutput } from "./types.ts";
import { validateSnapshot, type CodexSnapshot } from "./token-profiler.ts";
import { observationForChat, publishedObservation } from "./published-observation.ts";

const SAFE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export class LocalStore {
  private readonly root: string;
  constructor(root = ".parallel-state") { this.root=root; }
  private path(id: string): string {
    if (!SAFE.test(id)) throw new Error("invalid store key");
    return join(this.root,id+".json");
  }
  private async save(id:string,content: unknown):Promise<void>{
    await mkdir(this.root,{recursive:true});
    const file=this.path(id), temp=file+"."+process.pid+"."+Math.random().toString(36).slice(2)+".tmp";
    await writeFile(temp,JSON.stringify(content),{encoding:"utf8",flag:"wx",flush:true});
    await rename(temp,file);
  }
  async checkpoint(id:string,steps:StepOutput[],fingerprint?:string):Promise<void>{
    await this.save("task-"+id,{status:"running-unconfirmed",fingerprint,completed:steps,updatedAt:new Date().toISOString()});
  }
  async receipt(receipt:Receipt):Promise<void>{
    await this.save("task-"+receipt.packetId,{status:receipt.status,receipt,updatedAt:new Date().toISOString()});
  }
  async evidence(id:string,text:string):Promise<void>{
    await this.save("evidence-"+id,{text,createdAt:new Date().toISOString()});
  }
  async publishTokenSnapshot(snapshot:CodexSnapshot):Promise<void>{
    const safe = validateSnapshot(snapshot);
    if (!safe) throw new Error("invalid token snapshot");
    await this.save("published-token-usage", safe);
  }
  async tokenSnapshot():Promise<CodexSnapshot | null>{
    try { return validateSnapshot(await this.get("published-token-usage")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return null;
      throw new Error("published token snapshot unavailable");
    }
  }
  async landingCheckpoint(session: string, checkpoint: unknown): Promise<void> {
    await this.save("landing-" + session, checkpoint);
  }
  async publishObservation(value: unknown): Promise<void> {
    const safe = publishedObservation(value);
    if (!safe) throw new Error("invalid published observation");
    await this.save("published-codex-observation", safe);
  }
  async codexObservation() {
    try { return observationForChat(await this.get("published-codex-observation")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return null;
      throw new Error("published Codex observation unavailable");
    }
  }
  async get(id:string):Promise<unknown>{
    const raw=await readFile(this.path(id),"utf8");
    return JSON.parse(raw);
  }
}
