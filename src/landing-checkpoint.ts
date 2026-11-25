import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import { LocalStore } from "./store.ts";
import { record } from "./usage-observation.ts";

const exec = promisify(execFile);
const id = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;

export async function checkpointStoreRoot(root: string, sharedRoot?: string) {
  if (!sharedRoot) return join(root, ".parallel-state");
  const [current, shared] = await Promise.all([root, sharedRoot].map(async path => {
    const directory = await realpath(path);
    const [common, top] = await Promise.all([
      git(directory, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      git(directory, ["rev-parse", "--show-toplevel"]),
    ]);
    const [commonDir, worktree] = await Promise.all([realpath(common.trim()), realpath(top.trim())]);
    if (directory !== worktree) throw new Error("checkpoint path must be a checkout root");
    return { commonDir, worktree };
  }));
  if (current.commonDir !== shared.commonDir || shared.commonDir !== shared.worktree + sep + ".git")
    throw new Error("shared checkpoint path must be the primary checkout of this repository");
  const stateRoot = join(shared.worktree, ".parallel-state");
  const resolved = await realpath(stateRoot).catch(error => {
    if (error.code === "ENOENT") return stateRoot;
    throw error;
  });
  if (resolved !== stateRoot) throw new Error("shared checkpoint storage must remain in the checkout");
  return stateRoot;
}

async function git(root: string, args: string[]) {
  const { stdout } = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", root, ...args], {
    timeout: 3000, maxBuffer: 1024 * 1024,
  });
  return stdout;
}

export async function gitState(root: string) {
  const [branch, head, status] = await Promise.all([
    git(root, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(root, ["rev-parse", "--verify", "HEAD"]),
    git(root, ["status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all"]),
  ]);
  const paths = status.split("\0").filter(Boolean);
  return { branch: branch.trim(), head: head.trim(), dirty: paths.length > 0,
    changedFiles: paths.slice(0, 200).map(row => ({ status: row.slice(0, 2), path: row.slice(3) })),
    changedFileCount: paths.length };
}

function brief(value: unknown, max = 500): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) {
    throw new Error("checkpoint requires bounded single-line summaries and references");
  }
  return value;
}

function list(value: unknown, max = 300): string[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error("invalid checkpoint list");
  return value.map(item => brief(item, max));
}

function checkpointBrief(value: unknown) {
  const data = record(value);
  if (!Array.isArray(data.externalTasks) || data.externalTasks.length > 20) throw new Error("invalid external task list");
  const externalTasks = data.externalTasks.map(item => {
    const task = record(item);
    return { id: brief(task.id, 100), receipt: task.receipt === null ? null : brief(task.receipt, 200) };
  });
  if (new Set(externalTasks.map(task => task.id)).size !== externalTasks.length) throw new Error("duplicate external task IDs");
  const canonical = data.canonical === undefined ? undefined : record(data.canonical);
  if (canonical && canonical.state !== "read-back" && canonical.state !== "pending") {
    throw new Error("invalid canonical checkpoint state");
  }
  return { goal: brief(data.goal), constraints: list(data.constraints), completed: list(data.completed),
    current: brief(data.current), pending: list(data.pending), unverified: list(data.unverified),
    references: list(data.references), pullRequests: list(data.pullRequests), ci: list(data.ci), externalTasks,
    nextSafeAction: brief(data.nextSafeAction),
    ...(data.verification === undefined ? {} : { verification: list(data.verification) }),
    ...(canonical ? { canonical: { ref: brief(canonical.ref), state: canonical.state } } : {}),
  };
}

export async function saveCheckpoint(root: string, store: LocalStore, session: string, brief: unknown,
  emergency = false) {
  if (!id.test(session)) throw new Error("invalid landing session key");
  const handoff = checkpointBrief(brief);
  const known = record(record(brief).knownGit);
  const git = emergency
    ? typeof known.branch === "string" && typeof known.head === "string" && /^[a-f0-9]{40}$/.test(known.head)
      && typeof known.dirty === "boolean" ? { branch: known.branch.slice(0, 200), head: known.head, dirty: known.dirty } : null
    : await gitState(root);
  const checkpoint = { schema: "parallel-engine.landing/v1", state: "CHECKPOINTED", recordedAt: new Date().toISOString(),
    git, ...(emergency ? { checkpointOnly: true } : {}), ...handoff };
  await store.landingCheckpoint(session, checkpoint);
  const saved = await store.get("landing-" + session);
  if (JSON.stringify(saved) !== JSON.stringify(checkpoint)) throw new Error("checkpoint readback did not match");
  return { ...checkpoint, readBack: true };
}

export async function resumeCheckpoint(root: string, store: LocalStore, session: string) {
  if (!id.test(session)) throw new Error("invalid landing session key");
  const stored = record(await store.get("landing-" + session));
  if (stored.schema !== "parallel-engine.landing/v1" || stored.state !== "CHECKPOINTED") throw new Error("invalid landing checkpoint");
  const handoff = checkpointBrief(stored);
  const prior = record(stored.git);
  const git = await gitState(root);
  const gitNeedsReview = stored.checkpointOnly === true || git.head !== prior.head || git.branch !== prior.branch
    || git.dirty || prior.dirty !== false;
  const needsReconciliation = gitNeedsReview || handoff.externalTasks.length > 0
    || !!handoff.canonical || handoff.ci.length > 0;
  return { recordedAt: stored.recordedAt, priorGit: prior, git, gitNeedsReview,
    requiresExternalStatus: handoff.externalTasks, needsReconciliation, handoff,
    nextSafeAction: needsReconciliation
      ? "現行正本とGit・CIを再照合し、記録済みタスクがあれば状態とreceiptを取得してから、保存済みの次工程を判断する。"
      : handoff.nextSafeAction };
}
