import { createCompactTools } from "./compact-tools.ts";
import { ContextEngine, contextMetrics } from "./context.ts";
import { LocalStore } from "./store.ts";
import { evidenceId } from "./compress.ts";
import { resolve } from "node:path";
import { compressionMetrics } from "./token-profiler.ts";

/** Bounded CLI for the existing, authenticated Workspace App project.run action. */
const root=process.cwd();
const store=new LocalStore(resolve(root,".parallel-state","context"));
const call=createCompactTools(root,store);
const [op,first,second,third,fourth]=process.argv.slice(2);
function int(value:string|undefined):number|undefined {
  if(value===undefined)return undefined;
  if(!/^\d+$/.test(value))throw new Error("integer required");
  return Number(value);
}
async function main(){
  let result:unknown;
  switch(op){
    case "project":
    case "project-profile": result=await call("context",{op:"project",ref:first,query:second,maxChars:int(third),profile:op==="project-profile"}); break;
    case "lines": result=await call("context",{op:"project",ref:first,fromLine:int(second),toLine:int(third),maxChars:int(fourth)}); break;
    case "delta": result=await call("context",{op,ref:first,revision:second,maxChars:int(third)}); break;
    case "revision":
      if (!first || !second) throw new Error("source and revision required");
      result=await new ContextEngine(root,store).revision(first,second); break;
    case "evidence": result=await call("context",{op,id:first,offset:int(second),count:int(third)}); break;
    case "usage":
      if(first!==undefined)throw new Error("usage does not accept arguments");
      result={snapshot:await new LocalStore(resolve(root,".parallel-state")).tokenSnapshot()}; break;
    case "diagnostics-profile":
    case "diagnostics": {
      const engine=new ContextEngine(root,store);
      if(!first)throw new Error("source reference required");
      const source=await engine.read(first);
      const id=evidenceId(source);
      await store.evidence(id,source);
      const metrics=contextMetrics(source,int(second));
      result={ref:first,evidenceRef:id,authority:"local-only",...metrics,
        ...(op==="diagnostics-profile"?{compression:compressionMetrics(metrics.original,metrics.returned)}:{})};
      break;
    }
    case "status":result=await call("delegate",{op,id:first});break;
    case "delegate": result=await call("delegate",{op:"run",ref:first,goal:second,maxChars:int(third)});break;
    default:throw new Error("usage: context:call project|project-profile|lines|revision|delta|diagnostics|diagnostics-profile|evidence|usage|delegate|status");
  }
  console.log(JSON.stringify(result));
  if(result && typeof result==="object" && "status" in result && result.status==="failed")process.exitCode=2;
}
main().catch(err=>{console.error(err?.code ? "local context data unavailable" : String(err).slice(0,200));process.exitCode=1;});
