import { readFile } from "node:fs/promises";
import { createLocalSourceResolver } from "./source.ts";
import { evaluateCalibration } from "./tokens.ts";
import { limit } from "./compress.ts";
import { ParallelEngine, packetFingerprint } from "./engine.ts";
import { LocalStore } from "./store.ts";
import { OllamaProvider } from "./providers.ts";
import { configuredBridge } from "./bridge-provider.ts";
import { decideDelegation } from "./cost.ts";
import type { Role, WorkPacket } from "./types.ts";

const store=new LocalStore();
const [operation,arg,offsetArg,lengthArg]=process.argv.slice(2);
const model=process.env.PARALLEL_OLLAMA_MODEL;
const models=Object.fromEntries(["FAST","STANDARD","CODING-SPECIALIST","REASON-REVIEW"].map(role=>{
  const suffix = role.replaceAll("-","_");
  return [role,process.env["PARALLEL_OLLAMA_MODEL_"+suffix] || model];
})) as Record<Role,string>;

async function main():Promise<void>{
  if(operation==="run"||operation==="resume"){
    if(!arg) throw new Error("run requires packet JSON file");
    const packet=JSON.parse(await readFile(arg,"utf8")) as WorkPacket;
    let prior: {status?:string;fingerprint?:string;completed?:unknown[]} | undefined;
    try {prior=await store.get("task-"+packet.id) as typeof prior;}
    catch (error) {if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
    if(operation==="run" && prior)throw new Error("task id already exists; use another id or explicit resume");
    if(operation==="resume" && (!prior||prior.status!=="running-unconfirmed"||prior.fingerprint!==packetFingerprint(packet)))
      throw new Error("no matching unconfirmed checkpoint; resume denied");
    const recovered=operation==="resume"?(prior!.completed||[]).filter((x):x is import("./types.ts").StepOutput=>!!x&&typeof x==="object"&&"ok" in x&&x.ok===true):[];
    const bridge=configuredBridge();
    const engine=new ParallelEngine({
      inferenceSlots:bridge?1:2,
      provider:bridge??(Object.values(models).some(Boolean)?new OllamaProvider(models):undefined),
      resolveInput:process.env.PARALLEL_SOURCE_ROOT?createLocalSourceResolver(process.env.PARALLEL_SOURCE_ROOT):undefined,
      onCheckpoint:(steps,fingerprint)=>store.checkpoint(packet.id,steps,fingerprint),
      onEvidence:(id,text)=>store.evidence(id,text)
    });
    const result=await engine.run(packet,recovered);
    await store.receipt(result);
    console.log(JSON.stringify({id:result.packetId,status:result.status,summary:result.summary,completed:result.completed,failed:result.failed,evidenceIds:result.evidenceIds,estimatedReturnedTokens:result.estimatedReturnedTokens,tokenEstimateMethod:result.tokenEstimateMethod,resumed:result.resumed,inputMetricsPartial:result.inputMetricsPartial,durationMs:result.durationMs}));
    if(result.status==="failed")process.exitCode=2;
  } else if(operation==="estimate"){
    if(!arg)throw new Error("estimate requires JSON file");
    console.log(JSON.stringify(decideDelegation(JSON.parse(await readFile(arg,"utf8")))));
  } else if(operation==="calibrate"){
    if(!arg)throw new Error("calibrate requires measured tokenizer JSON");
    const samples=JSON.parse(await readFile(arg,"utf8"));
    console.log(JSON.stringify({method:"language-aware-uncalibrated-v1",...evaluateCalibration(samples)}));
  } else if(operation==="status"){
    if(!arg) throw new Error("status requires packet id");
    const state=await store.get("task-"+arg);
    const full=state as {status:string;updatedAt?:string;completed?:Array<{id:string;ok:boolean;error?:string}>;receipt?:{status:string;summary:string;completed:string[];failed:string[];evidenceIds:string[];estimatedReturnedTokens:number;tokenEstimateMethod?:string}};
    const receipt=full.receipt;
    console.log(JSON.stringify(receipt?{
      id:arg,status:receipt.status,summary:limit(receipt.summary,650),completed:receipt.completed,failed:receipt.failed,evidenceIds:receipt.evidenceIds,estimatedReturnedTokens:receipt.estimatedReturnedTokens,tokenEstimateMethod:receipt.tokenEstimateMethod,inputMetricsPartial:receipt.inputMetricsPartial,resumed:receipt.resumed
    }:{id:arg,status:full.status,completed:(full.completed||[]).map(x=>({id:x.id,ok:x.ok,error:x.error})),updatedAt:full.updatedAt}));
  } else if(operation==="evidence"){
    if(!arg) throw new Error("evidence requires evidence id");
    const item=await store.get("evidence-"+arg) as {text:string};
    const offset=offsetArg===undefined?0:Number(offsetArg);
    const count=lengthArg===undefined?1200:Number(lengthArg);
    if(!Number.isInteger(offset)||offset<0||!Number.isInteger(count)||count<1||count>5000)
      throw new Error("invalid evidence range");
    console.log(JSON.stringify({id:arg,offset,totalChars:item.text.length,text:item.text.slice(offset,offset+count),hasMore:offset+count<item.text.length}));
  } else {
    console.error("Usage: node src/cli.ts run <packet.json> | resume <packet.json> | estimate <cost.json> | calibrate <samples.json> | status <id> | evidence <sha24> [offset] [length]");
    process.exitCode=1;
  }
}
main().catch(err=>{console.error(String(err));process.exitCode=1;});
