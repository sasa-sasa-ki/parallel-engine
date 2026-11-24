import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { compact, evidenceId } from "./compress.ts";
import { estimateTokenProxy } from "./tokens.ts";
import { createLocalSourceResolver } from "./source.ts";
import { LocalStore } from "./store.ts";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const measure = (text: string) => ({ bytes: Buffer.byteLength(text), ...estimateTokenProxy(text) });

/** Local, bounded read-only projection. A digest is not a proof of remote authority. */
export class ContextEngine {
  private readonly resolveSource: (ref: string) => Promise<string>;
  private readonly store: LocalStore;
  private readonly root: string;
  constructor(root: string, store = new LocalStore()) {
    this.root = root;
    this.resolveSource = createLocalSourceResolver(root);
    this.store = store;
  }
  async read(ref: string): Promise<string> {
    const blocked=(path:string)=>path.split("/").some(p=>p.startsWith(".") || /^(?:secrets?|credentials?|node_modules|private[-_]?keys?)$/i.test(p))
      || /(?:\.pem|\.key|\.pfx|\.p12|\.env|\.kdbx)$/i.test(path);
    if (typeof ref!=="string"||!ref||ref.includes("\\")||ref.split("/").some(p=>!p||p==="."||p==="..")||blocked(ref))
      throw new Error("source is outside the approved file scope");
    const base=await realpath(this.root);
    const target=await realpath(resolve(base,ref));
    const rel=relative(base,target);
    if(!rel||rel===".."||rel.startsWith(".."+sep)||isAbsolute(rel)||blocked(rel.split(sep).join("/")))
      throw new Error("source is outside the approved file scope");
    return this.resolveSource(ref);
  }
  async project(args: {ref:string; query?:string; revision?:string; maxChars?:number; fromLine?:number; toLine?:number}) {
    const budget = args.maxChars ?? 1600;
    if (!Number.isInteger(budget) || budget < 200 || budget > 6000) throw new Error("maxChars must be 200..6000");
    if (args.query !== undefined && (typeof args.query !== "string" || args.query.length > 300)) throw new Error("invalid query");
    const source = await this.read(args.ref);
    const revision = digest(source);
    const sourceMetrics = measure(source);
    if (args.revision === revision && !args.query && args.fromLine === undefined && args.toLine === undefined)
      return {ref:args.ref, revision, unchanged:true, authority:"local-only", sourceMetrics};
    const lines = source.split(/\r?\n/);
    const start = args.fromLine ?? 1;
    const end = args.toLine ?? lines.length;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start<1 || end<start || start>lines.length || end>lines.length)
      throw new Error("invalid line range");
    const terms = (args.query ?? "").toLowerCase().trim().split(/\s+/).filter(Boolean);
    const rows = lines.slice(start-1,end).map((line,i)=>({line, number:start+i}));
    const matching = terms.length ? rows.filter(r=>terms.some(t=>r.line.toLowerCase().includes(t))) : rows;
    const selected = new Set<number>();
    for (const row of matching) for(let n=Math.max(start,row.number-1);n<=Math.min(end,row.number+1);n++) selected.add(n);
    const candidates = rows.filter(r=>selected.has(r.number));
    const unique = new Set<string>();
    const output:string[]=[];
    let chars=0, skipped=0;
    for(const row of candidates) {
      if(unique.has(row.line)){skipped++;continue;}
      unique.add(row.line);
      const rendered = `${row.number}: ${row.line}`;
      if(chars+rendered.length+1>budget){skipped++;continue;}
      output.push(rendered); chars+=rendered.length+1;
    }
    const evidenceRef = evidenceId(source);
    await this.store.evidence(evidenceRef,source);
    const excerpt = output.join("\n");
    return {ref:args.ref, revision, authority:"local-only", unchanged:false, excerpt,
      evidenceRef, sourceMetrics, returnedMetrics:measure(excerpt), sourceLines:lines.length,
      matchedLines:matching.length, returnedLines:output.length, omittedLines:lines.length-output.length,
      incomplete: output.length<lines.length || skipped>0, query:args.query??null};
  }
  async evidence(id:string, offset=0, count=1200) {
    if(!/^[a-f0-9]{24}$/.test(id)||!Number.isInteger(offset)||offset<0||!Number.isInteger(count)||count<1||count>5000)
      throw new Error("invalid evidence request");
    const entry=await this.store.get("evidence-"+id) as {text:string};
    return {id,offset,totalChars:entry.text.length,text:entry.text.slice(offset,offset+count),hasMore:offset+count<entry.text.length};
  }
}

/** Diagnostics preserve the full input separately when the caller requests evidence. */
export function contextMetrics(source:string, maxChars=1600) {
  if(!Number.isInteger(maxChars)||maxChars<200||maxChars>6000) throw new Error("invalid budget");
  const excerpt=compact(source,maxChars);
  return {excerpt,original:measure(source),returned:measure(excerpt),lossy:excerpt!==source};
}
