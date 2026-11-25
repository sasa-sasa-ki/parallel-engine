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
  async landingStage(session: string, stage: unknown): Promise<void> {
    await this.save("landing-stage-" + session, stage);
  }
  async publishObservation(value: unknown): Promise<void> {
    const safe = publishedObservation(value);
    if (!safe) throw new Error("invalid published observation");
    await this.save("published-codex-observation", safe);
  }
  async codexObservation() {
    const failed = { status: "observation-failed", reason: "公開観測を読み取れません。",
      nextSafeAction: "選択したセッションの最新観測を共有checkoutへ明示公開してください。" };
    try {
      const observation = observationForChat(await this.get("published-codex-observation"));
      if (!observation) return { ...failed, observation: null };
      if (!observation.expiresAt || observation.expired) {
        return { status: "expired", reason: "公開期限を過ぎたか、検証できる期限がありません。",
          nextSafeAction: "選択したセッションを共有checkoutへ再公開してください。", observation: null };
      }
      if (!observation.shortTerm && !observation.longTerm) return { ...failed, reason: "公開内に有効な利用枠観測がありません。", observation };
      return { status: "available", observation };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { status: "unpublished", reason: "共有checkoutに明示公開された観測がありません。",
          nextSafeAction: "表示するセッションを選び、共有checkoutで npm run usage:publish を実行してください。", observation: null };
      }
      return { ...failed, observation: null };
    }
  }
  async get(id:string):Promise<unknown>{
    const raw=await readFile(this.path(id),"utf8");
    return JSON.parse(raw);
  }
}
