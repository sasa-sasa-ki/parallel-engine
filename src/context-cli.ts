import { createCompactTools } from "./compact-tools.ts";
import { ContextEngine, contextMetrics } from "./context.ts";
import { LocalStore } from "./store.ts";
import { evidenceId } from "./compress.ts";
import { resolve } from "node:path";
import { compressionMetrics } from "./token-profiler.ts";
import { reconcileCheckout, runRecipe } from "./workflow-recipe.ts";
import { selectContext } from "./adaptive-context.ts";

/** Bounded CLI for the existing, authenticated Workspace App project.run action. */
const root=process.cwd();
const store=new LocalStore(resolve(root,".parallel-state","context"));
const call=createCompactTools(root,store);
function int(value:string|undefined):number|undefined {
  if(value===undefined)return undefined;
  if(!/^\d+$/.test(value))throw new Error("integer required");
  return Number(value);
}
async function run([op,first,second,third,fourth]: string[]){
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
    case "usage-status":
      if(first!==undefined)throw new Error("usage-status does not accept arguments");
      result=await new LocalStore(resolve(root,".parallel-state")).codexObservation(); break;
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
    case "delegate-profile":
    case "delegate-dag": result=await call("delegate",{op:op==="delegate-dag"?"run-dag":"run-profile",ref:first,goal:second,query:third,maxChars:int(fourth)});break;
    default:throw new Error("usage: context:call project|project-profile|lines|revision|delta|diagnostics|diagnostics-profile|evidence|usage|usage-status|batch|batch-compact|delegate|delegate-profile|delegate-dag|status");
  }
  return result;
}

async function batch(input: string | undefined, compact = false) {
  if (!input || Buffer.byteLength(input) > 4000) throw new Error("batch requires a single bounded JSON argument");
  let operations: unknown;
  try { operations = JSON.parse(input); } catch { throw new Error("invalid batch JSON"); }
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > 4) throw new Error("provide 1..4 read operations");
  const lengths = { project: [2, 4], "project-profile": [2, 4], lines: [4, 5], revision: [3, 3], delta: [3, 4] };
  for (const args of operations) {
    if (!Array.isArray(args) || args.some(arg => typeof arg !== "string") || !Object.hasOwn(lengths, args[0])) {
      throw new Error("unsupported batch operation");
    }
    const [min, max] = lengths[args[0] as keyof typeof lengths];
    if (args.length < min || args.length > max) throw new Error("invalid batch arguments");
    const budget = args[0] === "revision" ? undefined : args[0] === "lines" ? args[4] : args[3];
    if (budget !== undefined && (int(budget) ?? 0) > 1600) throw new Error("batch maxChars must be at most 1600");
  }
  const results = [];
  for (const args of operations) {
    try {
      let result = await run(args);
      // Compact mode omits only optional measurement metadata, never evidence or results.
      if (compact && args[0] !== "project-profile" && result && typeof result === "object" && !Array.isArray(result)) {
        const { sourceMetrics, returnedMetrics, ...content } = result as Record<string, unknown>;
        result = content;
      }
      results.push({ result });
    }
    catch { results.push({ error: "read-unavailable" }); }
  }
  return { results };
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "recipe") {
    if (args.length !== 3) throw new Error("recipe requires a fixed name and one bounded argument");
    const context = new ContextEngine(root, store);
    const result = args[1] === "reconcile-checkout"
      ? await reconcileCheckout(root, context, store, args[2]) : await runRecipe(context, store, args[1], args[2]);
    console.log(JSON.stringify(result));
    return;
  }
  if (args[0] === "adaptive") {
    if (args.length !== 2 || Buffer.byteLength(args[1]) > 1600) throw new Error("adaptive requires one bounded JSON argument");
    console.log(JSON.stringify(selectContext(JSON.parse(args[1]))));
    return;
  }
  const isBatch = args[0] === "batch" || args[0] === "batch-compact";
  if (isBatch && args.length !== 2) throw new Error("batch accepts one JSON argument");
  const result = isBatch ? await batch(args[1], args[0] === "batch-compact") : await run(args);
  console.log(JSON.stringify(result));
  if(result && typeof result==="object" && "status" in result && result.status==="failed")process.exitCode=2;
}
main().catch(err=>{console.error(err?.code ? "local context data unavailable" : String(err).slice(0,200));process.exitCode=1;});
