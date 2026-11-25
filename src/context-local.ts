import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import { ContextEngine, assertContextRef } from "./context.ts";
import { contextPacket, type ContextFragment } from "./context-packet.ts";
import { LocalStore } from "./store.ts";
import { record, observationTime } from "./usage-observation.ts";
import { reconcileCheckout } from "./workflow-recipe.ts";

const execute = promisify(execFile);
const canonRemote = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)sasa-sasa-ki\/memorizer-data(?:\.git)?\/?$/i;
async function git(root: string, ...args: string[]) {
  const { stdout } = await execute("git", ["--no-optional-locks", "-C", root, ...args], {
    timeout: 5000, maxBuffer: 262144, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout;
}

const canonicalTips = new Map<string, { commit: string; observedAt: string }>();
async function verifyCanonicalMain(root: string) {
  const verified = canonicalTips.get(root);
  if (verified) return verified;
  const remote = (await git(root, "remote", "get-url", "origin")).trim();
  if (!canonRemote.test(remote)) throw new Error("unexpected canonical remote");
  const commit = (await git(root, "ls-remote", "--exit-code", "origin", "refs/heads/main")).split(/\s+/)[0];
  const local = (await git(root, "rev-parse", "--verify", "refs/heads/main")).trim();
  if (!/^[a-f0-9]{40}$/.test(commit) || local !== commit) throw new Error("canonical local main differs from remote; synchronize before reading");
  const result = { commit, observedAt: new Date().toISOString() };
  canonicalTips.set(root, result);
  return result;
}

async function project(request: Record<string, unknown>) {
  const { kind, root, ref, query, revision, maxChars, fromLine, toLine } = request;
  if (kind !== "workspace" && kind !== "canonical" && kind !== "web" && kind !== "ci") throw new Error("invalid context source kind");
  if (typeof root !== "string" || !isAbsolute(root) || typeof ref !== "string") throw new Error("absolute root and relative ref required");
  assertContextRef(ref);
  const directory = await realpath(root);
  const stateRoot = resolve(process.env.PARALLEL_LOCAL_CONTEXT_STATE ?? ".parallel-state/local-context");
  const key = createHash("sha256").update(kind).update("\0").update(directory).digest("hex").slice(0, 24);
  const engine = new ContextEngine(directory, new LocalStore(resolve(stateRoot, key)));
  if (request.operation === "evidence") {
    if (typeof request.id !== "string") throw new Error("evidence ID required");
    return engine.evidence(request.id, request.offset as number | undefined, request.count as number | undefined);
  }
  const options = { ref, query: query as string | undefined, revision: revision as string | undefined,
    maxChars: maxChars as number | undefined, fromLine: fromLine as number | undefined, toLine: toLine as number | undefined };
  if (kind === "canonical") {
    const { commit, observedAt } = await verifyCanonicalMain(directory);
    const blob = (await git(directory, "rev-parse", "--verify", `${commit}:${ref}`)).trim();
    if (!/^[a-f0-9]{40}$/.test(blob) || (await git(directory, "cat-file", "-t", blob)).trim() !== "blob") {
      throw new Error("canonical source is not a file");
    }
    const coordinates = { authority: "github-main-verified", commit, blob, observedAt };
    if (request.knownBlob === blob && query === undefined && fromLine === undefined && toLine === undefined) {
      return { ref, unchanged: true, ...coordinates };
    }
    const source = await git(directory, "cat-file", "blob", blob);
    if (source.includes("\0")) throw new Error("binary content not accepted");
    return { ...await engine.projectText(options, source), ...coordinates };
  }
  const capturedAt = observationTime(request.capturedAt);
  const sourceRef = request.sourceRef;
  if ((kind === "web" || kind === "ci") && (typeof sourceRef !== "string" || !sourceRef.trim() || sourceRef.length > 300 || !capturedAt)) {
    throw new Error("captured Web and CI sources must include provenance and observation time");
  }
  return { ...await engine.project(options), ...(kind === "workspace" ? {} : { kind, sourceRef, capturedAt }) };
}

async function handoffPlan(value: unknown) {
  const { canonicalRoot, workspaceRoot, projectId, captureRef, workspaceReads, knownBlobs } = record(value);
  if (typeof canonicalRoot !== "string" || !isAbsolute(canonicalRoot) || typeof workspaceRoot !== "string"
    || !isAbsolute(workspaceRoot) || typeof projectId !== "string" || !/^[a-z0-9-]{1,80}$/.test(projectId)
    || typeof captureRef !== "string" || !Array.isArray(workspaceReads) || workspaceReads.length > 4)
    throw new Error("handoff requires explicit canonical and workspace roots, project ID and bounded reads");
  assertContextRef(captureRef);
  const canonical = await realpath(canonicalRoot);
  const workspace = await realpath(workspaceRoot);
  const tip = await verifyCanonicalMain(canonical);
  const known = record(knownBlobs);
  const authorityRefs = ["AGENTS.md", "VERSION", "charters/charter.md", "charters/workspace-charter.md",
    `projects/${projectId}/project.md`];
  const authorities = await Promise.all(authorityRefs.map(async ref => {
    try { return await project({ kind: "canonical", root: canonical, ref, maxChars: 1400, knownBlob: known[ref] }); }
    catch { return { ref, error: "authority-read-unavailable" }; }
  }));
  const store = new LocalStore(resolve(process.env.PARALLEL_LOCAL_CONTEXT_STATE ?? ".parallel-state/local-context", "handoff"));
  const context = new ContextEngine(workspace, store);
  const [reads, reconciliation] = await Promise.all([
    Promise.all(workspaceReads.map(async (value: unknown) => {
      const { ref, query, revision, fromLine, toLine } = record(value);
      try {
        if (typeof ref !== "string") throw new Error("ref required");
        return await context.project({ ref, query: query as string | undefined, revision: revision as string | undefined,
          fromLine: fromLine as number | undefined, toLine: toLine as number | undefined, maxChars: 1000 });
      } catch { return { ref: typeof ref === "string" ? ref : null, error: "read-unavailable" }; }
    })),
    reconcileCheckout(workspace, context, store, captureRef),
  ]);
  // Do not assign freshness to a captured PR/CI result.
  return { recipe: "handoff", canonical: tip, authorities, reads, reconciliation,
    incomplete: authorities.some(item => "error" in item || ("incomplete" in item && item.incomplete))
      || reads.some(item => "error" in item || ("incomplete" in item && item.incomplete))
      || reconciliation.unverified.length > 0,
    nextSafeAction: "Review incomplete authority excerpts first. Recheck PR/CI coordinates if the capture's observation is insufficient for the next operation." };
}

async function main() {
  const path = process.argv[2];
  if (!path) throw new Error("usage: node src/context-local.ts <local request.json>");
  const option = process.argv[3];
  if (option !== undefined && option !== "--packet" && option !== "--handoff") throw new Error("invalid local context option");
  const packet = option === "--packet";
  const requests: unknown = JSON.parse(await readFile(path, "utf8"));
  if (option === "--handoff") {
    console.log(JSON.stringify(await handoffPlan(requests)));
    return;
  }
  if (!Array.isArray(requests) || requests.length < 1 || requests.length > 12) throw new Error("provide 1..12 context requests");
  const results = [];
  const fragments: ContextFragment[] = [];
  for (const request of requests) {
    const input = record(request);
    const result = await project(input);
    results.push(result);
    if (packet) {
      const observation = record(result);
      if (typeof input.sourceId !== "string" || !input.sourceId.trim() || input.sourceId.length > 120
        || typeof observation.excerpt !== "string" || typeof observation.revision !== "string" || typeof observation.evidenceRef !== "string") {
        throw new Error("packet requires a source ID and a new evidence-bearing projection per source");
      }
      fragments.push({ ref: `${input.sourceId}/${input.ref}`, revision: observation.revision,
        evidenceRef: observation.evidenceRef, text: observation.excerpt, stable: input.stable === true });
    }
  }
  if (!packet) console.log(JSON.stringify(results));
  else console.log(JSON.stringify({ ...contextPacket(fragments), evidence: results.map(result => {
    const { excerpt, ...metadata } = record(result);
    return metadata;
  }) }));
}

main().catch(error => {
  console.error(error instanceof SyntaxError || error?.code || error?.cmd ? "local context request unavailable" : error.message);
  process.exitCode = 1;
});
