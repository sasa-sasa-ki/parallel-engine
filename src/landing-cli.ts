import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { appServerUsageSource, readAccountActivity, readThreadGoal } from "./app-server-usage.ts";
import { resumeCheckpoint, saveCheckpoint } from "./landing-checkpoint.ts";
import { rolloutSource, rolloutThreadId } from "./rollout-observation.ts";
import { assessLanding, defaultLandingPolicy, readLanding, type LandingPolicy, type StageBudget } from "./safe-landing.ts";
import { LocalStore } from "./store.ts";
import { observeAppServer } from "./usage-observation.ts";
import { estimateLifecycle } from "./context-lifecycle.ts";

function landingObservation(assessment: ReturnType<typeof assessLanding>) {
  return { state: assessment.state, coverage: assessment.coverage, reserveTokens: assessment.reserveTokens,
    reasons: assessment.reasons, contextRemaining: assessment.context?.remainingTokens ?? null,
    shortTermRemainingPct: assessment.shortTerm?.remainingPct ?? null, longTermRemainingPct: assessment.longTerm?.remainingPct ?? null };
}

async function main() {
  const [operation, first, second, third, fourth, fifth, ...rest] = process.argv.slice(2);
  const root = process.cwd();
  const store = new LocalStore(resolve(root, ".parallel-state"));
  let result: unknown;
  if (operation === "recipe" && first === "checkpoint" && second && third && fourth && !fifth && !rest.length) {
    const [{ assessment }, brief] = await Promise.all([
      readLanding(rolloutSource(third)), readFile(fourth, "utf8"),
    ]);
    const saved = await saveCheckpoint(root, store, second, JSON.parse(brief));
    result = { recipe: "checkpoint", key: second, state: saved.state, readBack: saved.readBack,
      recordedAt: saved.recordedAt, git: { branch: saved.git.branch, head: saved.git.head, dirty: saved.git.dirty },
      observation: landingObservation(assessment), canonical: saved.canonical ?? null, ci: saved.ci,
      externalTasks: saved.externalTasks, nextSafeAction: saved.nextSafeAction };
  } else if (operation === "recipe" && first === "resume" && second && third && !fourth && !fifth && !rest.length) {
    const [{ assessment }, resumed] = await Promise.all([
      readLanding(rolloutSource(third)), resumeCheckpoint(root, store, second),
    ]);
    const { priorGit, git, ...handoff } = resumed;
    result = { recipe: "resume", key: second, ...handoff,
      git: { branch: git.branch, head: git.head, dirty: git.dirty, priorHead: priorGit.head },
      observation: landingObservation(assessment) };
  } else if (operation === "stage" && first && second && third && fourth && !fifth && !rest.length) {
    if (await rolloutThreadId(first) !== third) throw new Error("selected rollout does not belong to the selected thread");
    const stage = JSON.parse(await readFile(fourth, "utf8")) as StageBudget;
    const usage = await rolloutSource(first).read();
    const goal = await readThreadGoal(second, third).catch(() => null);
    result = { usage, assessment: assessLanding(usage, stage, undefined, Date.now(), goal) };
  } else if (operation === "lifecycle" && first && !second) {
    result = estimateLifecycle(JSON.parse(await readFile(first, "utf8")));
  } else if (operation === "goal" && first && second && !third) {
    result = { goal: await readThreadGoal(first, second) };
  } else if (operation === "status" && first && !fourth && !fifth) {
    const stage = second ? JSON.parse(await readFile(second, "utf8")) as StageBudget : null;
    const policy = third ? { ...defaultLandingPolicy, ...JSON.parse(await readFile(third, "utf8")) } as LandingPolicy : undefined;
    result = await readLanding(rolloutSource(first), stage, policy);
  } else if (operation === "hook-stage" && first && second && !third) {
    const thread = await rolloutThreadId(first);
    if (!thread) throw new Error("selected Codex session is unavailable");
    const stage = second === "--clear" ? null : JSON.parse(await readFile(second, "utf8")) as StageBudget;
    const { assessment } = await readLanding(rolloutSource(first), stage);
    await store.landingStage(thread, stage);
    result = { configured: stage !== null, assessment };
  } else if (operation === "account-snapshot" && first && second && !third) {
    const usage = observeAppServer(JSON.parse(await readFile(first, "utf8")), second);
    result = { usage, assessment: assessLanding(usage) };
  } else if (operation === "account" && first && !second) {
    result = await readLanding(appServerUsageSource(first));
  } else if (operation === "account-activity" && first && !second) {
    result = await readAccountActivity(first);
  } else if (operation === "checkpoint" && first && second && !third) {
    result = await saveCheckpoint(root, store, first, JSON.parse(await readFile(second, "utf8")));
  } else if (operation === "resume" && first && !second) {
    result = await resumeCheckpoint(root, store, first);
  } else {
    throw new Error("usage: landing-cli status|hook-stage|account|account-activity|account-snapshot|stage|goal|lifecycle|checkpoint|resume|recipe (see docs/safe-landing.md)");
  }
  console.log(JSON.stringify(result));
}

main().catch(error => {
  // File errors and JSON parse errors can include private paths or literal input.
  if (error instanceof SyntaxError) console.error("invalid local JSON");
  else if (error?.code || error?.cmd) console.error("safe landing could not read or write local state");
  else console.error(error.message);
  process.exitCode = 1;
});
