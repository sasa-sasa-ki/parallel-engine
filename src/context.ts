import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { compact, evidenceId } from "./compress.ts";
import { compressionMetrics, measureText } from "./token-profiler.ts";
import { createLocalSourceResolver } from "./source.ts";
import { LocalStore } from "./store.ts";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const checkBudget = (budget: number) => {
  if (!Number.isInteger(budget) || budget < 200 || budget > 6000) throw new Error("maxChars must be 200..6000");
};

export function assertContextRef(ref: string) {
  if (typeof ref !== "string" || !ref || /[\\:]/.test(ref) || ref.split("/").some(p => !p)) {
    throw new Error("source is outside the approved file scope");
  }
  const blockedSegment = ref.split("/").some(p => p.startsWith(".")
    || /^(?:secrets?|credentials?|node_modules|private[-_]?keys?)$/i.test(p));
  if (blockedSegment || /(?:\.pem|\.key|\.pfx|\.p12|\.env|\.kdbx)$/i.test(ref) || /(?:^|\/)rollout-[^/]+\.jsonl$/i.test(ref)) {
    throw new Error("source is outside the approved file scope");
  }
}

type Projection = {ref:string; query?:string; revision?:string; maxChars?:number; fromLine?:number; toLine?:number; profile?:boolean};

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
    assertContextRef(ref);
    const base=await realpath(this.root);
    const target=await realpath(resolve(base,ref));
    const rel=relative(base,target);
    if(!rel||rel===".."||rel.startsWith(".."+sep)||isAbsolute(rel))
      throw new Error("source is outside the approved file scope");
    assertContextRef(rel.split(sep).join("/"));
    return this.resolveSource(rel.split(sep).join("/"));
  }
  async project(args: Projection) {
    return this.projectText(args, await this.read(args.ref));
  }
  async projectText(args: Projection, source: string) {
    const budget = args.maxChars ?? 1600;
    checkBudget(budget);
    if (args.query !== undefined && (typeof args.query !== "string" || args.query.length > 300)) throw new Error("invalid query");
    const revision = digest(source);
    const sourceMetrics = measureText(source);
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
    const matched = new Set(matching.map(row => row.number));
    // Keep matching lines ahead of their neighboring context when the budget is tight.
    const candidates = [...matching, ...rows.filter(row => selected.has(row.number) && !matched.has(row.number))];
    const unique = new Set<string>();
    const output: Array<{number:number; text:string}> = [];
    let chars=0, skipped=0;
    for(const row of candidates) {
      if(unique.has(row.line)){skipped++;continue;}
      const rendered = `${row.number}: ${row.line}`;
      if(chars+rendered.length+1>budget){skipped++;continue;}
      unique.add(row.line);
      output.push({ number:row.number, text:rendered }); chars+=rendered.length+1;
    }
    const evidenceRef = evidenceId(source);
    await this.store.evidence(evidenceRef,source);
    const excerpt = output.sort((a,b) => a.number-b.number).map(row => row.text).join("\n");
    const returnedMetrics = measureText(excerpt);
    return {ref:args.ref, revision, authority:"local-only", unchanged:false, excerpt,
      evidenceRef, sourceMetrics, returnedMetrics, sourceLines:lines.length,
      ...(args.profile ? { compression:compressionMetrics(sourceMetrics, returnedMetrics) } : {}),
      matchedLines:matching.length, returnedLines:output.length, omittedLines:lines.length-output.length,
      incomplete: output.length<lines.length || skipped>0, query:args.query??null};
  }
  async revision(ref: string, known: string) {
    if (!/^[a-f0-9]{64}$/.test(known)) throw new Error("invalid revision");
    const revision = digest(await this.read(ref));
    return { ref, revision, authority: "local-only", unchanged: revision === known };
  }
  async delta(ref: string, baseRevision: string, maxChars = 1200) {
    return this.deltaText(ref, baseRevision, maxChars, await this.read(ref));
  }
  async deltaText(ref: string, baseRevision: string, maxChars: number, source: string) {
    checkBudget(maxChars);
    if (!/^[a-f0-9]{64}$/.test(baseRevision)) throw new Error("invalid base revision");
    const revision = digest(source);
    const authority = "local-only";
    if (revision === baseRevision) return { ref, revision, authority, unchanged: true };
    const baseEvidenceRef = baseRevision.slice(0, 24);
    let previous: {text: string};
    try { previous = await this.store.get("evidence-" + baseEvidenceRef) as {text: string}; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { ref, revision, authority, unchanged: false, baseAvailable: false };
      }
      throw error;
    }
    if (typeof previous?.text !== "string" || digest(previous.text) !== baseRevision) throw new Error("base evidence revision mismatch");
    // Split only at LF so that line-ending-only changes remain visible.
    const before = previous.text.split("\n"), after = source.split("\n");
    let prefix = 0, suffix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
    while (suffix < before.length - prefix && suffix < after.length - prefix
      && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
    const removedLines = before.length - prefix - suffix;
    const addedLines = after.length - prefix - suffix;
    const changed = after.slice(prefix, prefix + addedLines).join("\n");
    const excerpt = changed.slice(0, maxChars);
    const evidenceRef = revision.slice(0, 24);
    await this.store.evidence(evidenceRef, source);
    return {ref, revision, authority, unchanged:false, baseAvailable:true, baseEvidenceRef, evidenceRef,
      fromLine:prefix+1, removedLines, addedLines, excerpt,
      incomplete: changed.length > excerpt.length};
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
  return {excerpt,original:measureText(source),returned:measureText(excerpt),lossy:excerpt!==source};
}
