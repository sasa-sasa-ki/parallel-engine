import { randomUUID } from "node:crypto";
import { ContextEngine, contextMetrics } from "./context.ts";
import { BridgeProvider, configuredBridge, SPECIALIST_PROFILE } from "./bridge-provider.ts";
import { ParallelEngine } from "./engine.ts";
import { LocalStore } from "./store.ts";
import { limit } from "./compress.ts";
import { compressionMetrics } from "./token-profiler.ts";
import { specialistRoles, type InferenceProvider, type Receipt } from "./types.ts";
import { runSpecialist, selectSpecialistRoles } from "./specialist.ts";

export const toolDefinitions = [
  {name:"context",description:"Local read-only projection, revision or evidence lookup. Usage reads an explicitly published numeric snapshot.",inputSchema:{type:"object",properties:{op:{enum:["project","delta","compact","evidence","usage"]},ref:{type:"string"},query:{type:"string"},revision:{type:"string"},fromLine:{type:"integer"},toLine:{type:"integer"},text:{type:"string"},maxChars:{type:"integer"},id:{type:"string"},offset:{type:"integer"},count:{type:"integer"},profile:{type:"boolean"}},required:["op"],additionalProperties:false}},
  {name:"delegate",description:"Run bounded local read-only analysis or inspect its compact receipt.",inputSchema:{type:"object",properties:{op:{enum:["run","run-profile","run-dag","status"]},ref:{type:"string"},goal:{type:"string"},query:{type:"string"},id:{type:"string"},maxChars:{type:"integer"},profile:{type:"boolean"},roles:{type:"array",items:{enum:specialistRoles},minItems:1,maxItems:2,uniqueItems:true,description:"Choose one role, or explicitly name two independent roles for run-dag."}},required:["op"],additionalProperties:false}}
];

export function createCompactTools(root:string,store=new LocalStore(),provider:InferenceProvider|undefined=configuredBridge()){
  const context = new ContextEngine(root,store);
  // Share one inference slot per server instance; the Gateway also serializes its resident worker.
  let busy=false;
  return async (name:string,args:Record<string,unknown>):Promise<unknown>=>{
    if(name==="context"){
      if(args.op==="project")return context.project({ref:requiredString(args.ref,"ref",300),query:optionalString(args.query,300),revision:optionalString(args.revision,64),maxChars:optionalInteger(args.maxChars),fromLine:optionalInteger(args.fromLine),toLine:optionalInteger(args.toLine),profile:args.profile===true});
      if(args.op==="delta")return context.delta(requiredString(args.ref,"ref",300),requiredString(args.revision,"revision",64),optionalInteger(args.maxChars));
      if(args.op==="compact"){
        const result = contextMetrics(requiredString(args.text,"text",16000),optionalInteger(args.maxChars));
        return args.profile === true ? {...result,compression:compressionMetrics(result.original,result.returned)} : result;
      }
      if(args.op==="evidence")return context.evidence(requiredString(args.id,"id",24),optionalInteger(args.offset),optionalInteger(args.count));
      if(args.op==="usage")return {snapshot:await store.tokenSnapshot()};
    }
    if(name==="delegate"){
      if(args.op==="status"){
        const id=requiredString(args.id,"id",36);
        const record=await store.get("task-"+id) as {status:string;receipt?:Receipt};
        return record.receipt?projection(record.receipt):{id,status:record.status};
      }
      const specialist = provider instanceof BridgeProvider && provider.modelId === SPECIALIST_PROFILE ? provider : undefined;
      const legacyRun = args.op === "run";
      if (args.op === "run-profile" || args.op === "run-dag" || (legacyRun && specialist)) {
        if (!specialist) throw new Error("v-c:paralell is not configured");
        if (busy) throw new Error("local specialist busy; retry after current task");
        const ref = requiredString(args.ref, "ref", 300);
        const goal = requiredString(args.goal, "goal", 2000);
        const query = legacyRun ? optionalString(args.query, 300) : requiredString(args.query, "query", 300);
        const maxChars = optionalInteger(args.maxChars) ?? (legacyRun ? 1200 : 1800);
        const dag = args.op === "run-dag";
        const roles = selectSpecialistRoles(args.roles, dag);
        if (maxChars < 200 || maxChars > 4000) throw new Error("maxChars must be 200..4000");
        busy = true;
        try {
          const source = await context.project({ ref, query, maxChars });
          if (!("excerpt" in source) || source.excerpt === undefined || source.evidenceRef === undefined
            || source.incomplete === undefined) throw new Error("source projection unavailable");
          return projection(await runSpecialist({ id: randomUUID(), goal, store, source: {
            excerpt: source.excerpt, evidenceRef: source.evidenceRef, incomplete: source.incomplete,
          }, provider: specialist, dag, roles, legacySummary: legacyRun ? true : undefined }));
        } finally { busy = false; }
      }
      if(args.op==="run"){
        if(!provider)throw new Error("Bridge specialist is not configured; no fallback");
        if(busy)throw new Error("local specialist busy; retry after current task");
        const ref=requiredString(args.ref,"ref",300);
        const goal=requiredString(args.goal,"goal",2000);
        const budget=optionalInteger(args.maxChars)??1200;
        if(budget<200||budget>4000)throw new Error("maxChars must be 200..4000");
        const id=randomUUID();
        busy=true;
        try{
          const engine=new ParallelEngine({inferenceSlots:1,provider,profileTokens:args.profile===true,resolveInput:ref=>context.read(ref),
            onCheckpoint:(steps,fingerprint)=>store.checkpoint(id,steps,fingerprint),onEvidence:(id,text)=>store.evidence(id,text)});
          const receipt=await engine.run({id,goal,steps:[{id:"review",kind:"infer",role:"CODING-SPECIALIST",inputRef:ref,maxOutputChars:budget}],evidenceMode:"local",maxReceiptChars:budget+100});
          await store.receipt(receipt);
          return projection(receipt);
        }finally{busy=false;}
      }
    }
    throw new Error("unknown tool operation");
  };
}
function requiredString(value:unknown,name:string,max:number):string{
  if(typeof value!=="string"||!value.trim()||value.length>max)throw new Error("invalid "+name);
  return value;
}
function optionalString(value:unknown,max:number):string|undefined{
  return value===undefined?undefined:requiredString(value,"string",max);
}
function optionalInteger(value:unknown):number|undefined{
  if(value===undefined)return undefined;
  if(typeof value!=="number"||!Number.isSafeInteger(value))throw new Error("invalid integer");
  return value;
}
function projection(receipt:Receipt){
  return {id:receipt.packetId,status:receipt.status,
    ...(receipt.specialist ? { specialist: receipt.specialist,
      ...(receipt.specialist.legacySummary ? { summary: limit(
        receipt.specialist.findings.map(finding => finding.conclusion).join("\n") || receipt.summary, 4100) } : {}),
      errors: receipt.steps.filter(step => !step.ok).map(step => ({ step: step.id, reason: step.error })) }
      : { summary:limit(receipt.summary,4100) }), failed:receipt.failed,
    evidenceIds:receipt.evidenceIds,estimatedReturnedTokens:receipt.estimatedReturnedTokens,tokenEstimateMethod:receipt.tokenEstimateMethod,durationMs:receipt.durationMs,
    ...(receipt.tokenProfile ? {tokenProfile:receipt.tokenProfile} : {})};
}
