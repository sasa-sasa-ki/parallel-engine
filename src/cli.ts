import { readFile } from "node:fs/promises";
import { ParallelEngine } from "./engine.ts";
import { LocalStore } from "./store.ts";
import { OllamaProvider } from "./providers.ts";
import { decideDelegation } from "./cost.ts";
import type { Role, WorkPacket } from "./types.ts";

const store=new LocalStore();
const [operation,arg]=process.argv.slice(2);
const model=process.env.PARALLEL_OLLAMA_MODEL;
const models=Object.fromEntries(["FAST","STANDARD","CODING-SPECIALIST","REASON-REVIEW"].map(role=>[role,model])) as Record<Role,string>;

async function main():Promise<void>{
  if(operation==="run"){
    if(!arg) throw new Error("run requires packet JSON file");
    const packet=JSON.parse(await readFile(arg,"utf8")) as WorkPacket;
    const engine=new ParallelEngine({
      provider:model?new OllamaProvider(models):undefined,
      onCheckpoint:steps=>store.checkpoint(packet.id,steps),
      onEvidence:(id,text)=>store.evidence(id,text)
    });
    const result=await engine.run(packet);
    await store.receipt(result);
    console.log(JSON.stringify({id:result.packetId,status:result.status,summary:result.summary,completed:result.completed,failed:result.failed,evidenceIds:result.evidenceIds,estimatedReturnedTokens:result.estimatedReturnedTokens,durationMs:result.durationMs}));
    if(result.status==="failed")process.exitCode=2;
  } else if(operation==="estimate"){
    if(!arg)throw new Error("estimate requires JSON file");
    console.log(JSON.stringify(decideDelegation(JSON.parse(await readFile(arg,"utf8")))));
  } else if(operation==="status"){
    if(!arg) throw new Error("status requires packet id");
    const state=await store.get("task-"+arg);
    console.log(JSON.stringify(state));
  } else if(operation==="evidence"){
    if(!arg) throw new Error("evidence requires evidence id");
    console.log(JSON.stringify(await store.get("evidence-"+arg)));
  } else {
    console.error("Usage: node src/cli.ts run <packet.json> | estimate <cost.json> | status <id> | evidence <sha24>");
    process.exitCode=1;
  }
}
main().catch(err=>{console.error(String(err));process.exitCode=1;});
