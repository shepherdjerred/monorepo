import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import {
  CI_EXTENDED_REQUIRED_WORKFLOWS,
  CI_EXTENDED_VERIFY_PREFIX,
  CI_EXTENDED_VERIFY_WORKFLOW,
  isTerminalPipelineStatus,
  type ExtendedVerifyCommitRange,
  type ExtendedVerifyEvidence,
  type ExtendedVerifyNightRef,
  type ExtendedVerifyWorkflowFinding,
} from "#shared/ci-extended-verify.ts";
import {
  maintenanceApi,
  maintenanceGithub,
  MaintenancePipelineSchema,
  maintenanceStepLog,
  required,
  type MaintenancePipeline,
} from "#activities/maintenance/ci-maintenance-client.ts";

const REPO = { owner: "shepherdjerred", repo: "monorepo" };
/** Newest commit subjects an issue or comment lists. */
export const COMMIT_LIST_LIMIT = 40;
/**
 * About 100 manual main pipelines run a day, so 30 pages of 50 reach back
 * roughly two weeks. A streak older than that reports no last green night.
 */
const HISTORY_PAGES = 30;
/** Full reads while separating real nights from superseded no-work runs. */
const HISTORY_READS = 12;
/** How much of a failing step's output a report quotes. */
const LAST_LINES = 10;
const LAST_LINE_LENGTH = 200;
/** Step states that mean the step never produced a verdict. */
const UNFINISHED_STATES: ReadonlySet<string> = new Set([
  "created",
  "pending",
  "running",
  "blocked",
  "killed",
  "canceled",
  "skipped",
  "declined",
]);

const NightPipelineSchema = MaintenancePipelineSchema.extend({
  created: z.number().int().nonnegative(),
  variables: z.record(z.string(), z.string()).default({}),
});
type NightPipeline = z.infer<typeof NightPipelineSchema>;

/**
 * turbo's run summary: every task on a ` Failed:` line and the last
 * `Tasks: <n> successful, <m> total` count. Null when turbo printed neither,
 * which means the step ended before turbo finished.
 */
export function parseTurboSummary(
  lines: readonly string[],
): { failedTasks: string[]; totalTasks: number | null } | null {
  const failed = new Set<string>();
  let totalTasks: number | null = null;
  let summary = false;
  for (const raw of lines) {
    const line = raw.trim();
    const tasks = /^Tasks:\s+\d+ successful, (\d+) total$/u.exec(line);
    if (tasks?.[1] !== undefined) {
      totalTasks = Number(tasks[1]);
      summary = true;
    }
    const failedLine = /^Failed:\s+(\S.*)$/u.exec(line);
    if (failedLine?.[1] !== undefined) {
      summary = true;
      for (const task of failedLine[1].split(","))
        if (task.trim() !== "") failed.add(task.trim());
    }
  }
  return summary ? { failedTasks: [...failed].toSorted(), totalTasks } : null;
}

/** The workflow's own command step: the config extension names it after the workflow. */
function mainStep(
  pipeline: MaintenancePipeline,
  name: string,
): { id: number; state: string } | null {
  const step = pipeline.workflows
    .find((workflow) => workflow.name === name)
    ?.children?.find(
      (child) => child.type === "commands" && child.name === name,
    );
  return step === undefined
    ? null
    : { id: step.id, state: step.state ?? "pending" };
}

/**
 * A step that failed before the main one could start, such as the checkout.
 * Without it the night would read as starved of capacity.
 */
function earlierFailure(
  pipeline: MaintenancePipeline,
  name: string,
): { id: number; name: string; state: string } | null {
  const main = mainStep(pipeline, name);
  // A killed or running main step did start, so its own state is the answer.
  if (main !== null && !["created", "pending", "skipped"].includes(main.state))
    return null;
  const failed = pipeline.workflows
    .find((workflow) => workflow.name === name)
    ?.children?.find(
      (child) =>
        child.name !== name &&
        child.type !== "service" &&
        (child.state === "failure" || child.state === "error"),
    );
  return failed === undefined
    ? null
    : { id: failed.id, name: failed.name, state: failed.state ?? "failure" };
}

/** The end of a step's log, without colour codes or blank lines. */
export function lastLogLines(log: readonly string[]): string[] {
  return log
    .map((line) => stripVTControlCharacters(line).trimEnd())
    .filter((line) => line !== "")
    .slice(-LAST_LINES)
    .map((line) => line.slice(0, LAST_LINE_LENGTH));
}

/** What a workflow's state and main-step log say about it. */
export function workflowFinding(
  name: string,
  state: string | null,
  step: { state: string } | null,
  log: readonly string[] | null,
): ExtendedVerifyWorkflowFinding {
  if (state === null)
    return {
      name,
      state: "missing",
      failedTasks: [],
      totalTasks: null,
      // A workflow absent from a terminal pipeline is a pipeline fault, not
      // capacity starvation: starved is only a workflow that never finished.
      finished: true,
      detail: `no ${name} workflow ran`,
    };
  if (step === null)
    return {
      name,
      state,
      failedTasks: [],
      totalTasks: null,
      finished: !UNFINISHED_STATES.has(state),
      detail: `no ${name} command step (workflow ${state})`,
    };
  const summary = log === null ? null : parseTurboSummary(log);
  if (summary !== null && summary.failedTasks.length > 0)
    return {
      name,
      state,
      ...summary,
      finished: true,
      detail: `${summary.failedTasks.length.toString()} of ${summary.totalTasks?.toString() ?? "?"} tasks failed`,
    };
  if (UNFINISHED_STATES.has(step.state))
    return {
      name,
      state,
      failedTasks: [],
      totalTasks: summary?.totalTasks ?? null,
      finished: false,
      detail: `did not finish (no turbo summary; step state ${step.state})`,
    };
  return {
    name,
    state,
    failedTasks: [],
    totalTasks: summary?.totalTasks ?? null,
    finished: true,
    detail: `step ended ${step.state} without a failed turbo task`,
    ...(log === null ? {} : { lastLines: lastLogLines(log) }),
  };
}

async function unsuccessfulWorkflow(
  pipeline: MaintenancePipeline,
  name: string,
): Promise<ExtendedVerifyWorkflowFinding> {
  const state =
    pipeline.workflows.find((workflow) => workflow.name === name)?.state ??
    null;
  const earlier = earlierFailure(pipeline, name);
  if (state !== null && earlier !== null)
    return {
      name,
      state,
      failedTasks: [],
      totalTasks: null,
      finished: true,
      detail: `step ${earlier.name} ended ${earlier.state} before ${name} could start`,
      lastLines: lastLogLines(
        await maintenanceStepLog(pipeline.number, earlier.id),
      ),
    };
  const step = mainStep(pipeline, name);
  const log =
    step === null || UNFINISHED_STATES.has(step.state)
      ? null
      : await maintenanceStepLog(pipeline.number, step.id);
  return workflowFinding(name, state, step, log);
}

function nightRef(pipeline: NightPipeline): ExtendedVerifyNightRef {
  const source = pipeline.variables["CI_EXTENDED_SOURCE"];
  if (source === undefined || source === "")
    throw new Error(
      `Nightly pipeline ${pipeline.number.toString()} carries no CI_EXTENDED_SOURCE`,
    );
  return {
    pipeline: pipeline.number,
    url: `${required("WOODPECKER_URL")}/repos/${required("WOODPECKER_REPO_ID")}/pipeline/${pipeline.number.toString()}`,
    source,
    night: new Date(pipeline.created * 1000).toISOString().slice(0, 10),
    status: pipeline.status,
  };
}

async function nightPipeline(number: number): Promise<NightPipeline> {
  return NightPipelineSchema.parse(
    await maintenanceApi(`/${number.toString()}`),
  );
}

/** A night that ran the verification workflow (not a superseded no-work run). */
function ranVerification(pipeline: MaintenancePipeline): boolean {
  return pipeline.workflows.some(
    (workflow) => workflow.name === CI_EXTENDED_VERIFY_WORKFLOW,
  );
}

/** Green by the Workflow's own definition: every required workflow ran to success. */
function fullyGreen(pipeline: MaintenancePipeline): boolean {
  return (
    pipeline.status === "success" &&
    CI_EXTENDED_REQUIRED_WORKFLOWS.every(
      (name) =>
        pipeline.workflows.find((workflow) => workflow.name === name)?.state ===
        "success",
    )
  );
}

/** One page of manual main pipelines: the finished nightly runs before `before`, newest first. */
async function nightlyPage(page: number, before: number) {
  const query = new URLSearchParams({
    event: "manual",
    branch: "main",
    perPage: "50",
    page: page.toString(),
  });
  const batch = z
    .array(MaintenancePipelineSchema)
    .parse(await maintenanceApi(`?${query.toString()}`));
  const nights = batch
    .filter(
      (pipeline) =>
        pipeline.number < before &&
        pipeline.message.includes(CI_EXTENDED_VERIFY_PREFIX) &&
        isTerminalPipelineStatus(pipeline.status),
    )
    .toSorted((a, b) => b.number - a.number);
  return { nights, last: batch.length < 50 };
}

type EarlierNights = {
  previousNight: ExtendedVerifyNightRef | null;
  lastGreen: ExtendedVerifyNightRef | null;
};

/**
 * Earlier nightly pipelines, newest first: the previous night that ran and
 * the last green one. Stops as soon as both are known.
 */
async function earlierNights(before: number): Promise<EarlierNights> {
  const found: EarlierNights = { previousNight: null, lastGreen: null };
  let reads = 0;
  for (let page = 1; page <= HISTORY_PAGES; page++) {
    const { nights, last } = await nightlyPage(page, before);
    // Only a success can be a superseded no-work run; a red night always ran.
    const candidates = nights.filter(
      (night) => found.previousNight === null || night.status === "success",
    );
    for (const candidate of candidates) {
      if (reads >= HISTORY_READS) return found;
      reads++;
      const pipeline = await nightPipeline(candidate.number);
      if (!ranVerification(pipeline)) continue;
      const ref = nightRef(pipeline);
      found.previousNight ??= ref;
      if (fullyGreen(pipeline)) return { ...found, lastGreen: ref };
    }
    if (last) break;
  }
  return found;
}

async function commitRange(
  base: string,
  head: string,
): Promise<ExtendedVerifyCommitRange> {
  const github = await maintenanceGithub();
  const comparison = await github.rest.repos.compareCommitsWithBasehead({
    ...REPO,
    basehead: `${base}...${head}`,
    per_page: 1,
  });
  const total = comparison.data.total_commits;
  // Main is linear (squash merges), so the newest commits reachable from the
  // head are exactly the newest of the range.
  const newest =
    total === 0
      ? null
      : await github.rest.repos.listCommits({
          ...REPO,
          sha: head,
          per_page: Math.min(total, COMMIT_LIST_LIMIT),
        });
  const commits = (newest?.data ?? []).map((commit) => ({
    sha: commit.sha,
    subject: commit.commit.message.split("\n")[0] ?? "",
  }));
  return {
    base,
    head,
    total,
    commits,
    compareUrl: comparison.data.html_url,
  };
}

export const ciExtendedVerifyEvidenceActivities = {
  /**
   * Evidence for a finished night: each unsuccessful workflow's failed turbo
   * tasks or, without any, its failing step's last output; and on a red night
   * the previous and last green nights with the commits since each.
   */
  async collectExtendedVerifyEvidence(input: {
    pipeline: number;
    green: boolean;
  }): Promise<ExtendedVerifyEvidence> {
    const pipeline = await nightPipeline(input.pipeline);
    if (!pipeline.message.includes(CI_EXTENDED_VERIFY_PREFIX))
      throw new Error(
        `Pipeline ${input.pipeline.toString()} is not a nightly extended verify run`,
      );
    const night = nightRef(pipeline);
    const passed = new Set(
      pipeline.workflows
        .filter((workflow) => workflow.state === "success")
        .map((workflow) => workflow.name),
    );
    const expected = new Set([
      ...CI_EXTENDED_REQUIRED_WORKFLOWS,
      ...pipeline.workflows.map((workflow) => workflow.name),
    ]);
    const findings: ExtendedVerifyWorkflowFinding[] = [];
    for (const name of expected)
      if (!passed.has(name))
        findings.push(await unsuccessfulWorkflow(pipeline, name));
    if (input.green)
      return {
        night,
        findings,
        lastGreen: null,
        previousNight: null,
        sinceLastGreen: null,
        sincePreviousNight: null,
      };
    const { previousNight, lastGreen } = await earlierNights(pipeline.number);
    return {
      night,
      findings,
      lastGreen,
      previousNight,
      sinceLastGreen:
        lastGreen === null
          ? null
          : await commitRange(lastGreen.source, night.source),
      sincePreviousNight:
        previousNight === null
          ? null
          : await commitRange(previousNight.source, night.source),
    };
  },
};
export type CiExtendedVerifyEvidenceActivities =
  typeof ciExtendedVerifyEvidenceActivities;
