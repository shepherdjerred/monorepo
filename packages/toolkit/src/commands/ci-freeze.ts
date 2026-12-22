import { parseArgs } from "node:util";
import { z } from "zod";
import { GitHubClient } from "#lib/ci/github.ts";
import {
  assertMainIdentity,
  completedVerdict,
  readMainTip,
} from "#lib/ci/main/pipeline.ts";
import { reportCommandError } from "#lib/ci/output.ts";
import { githubToken } from "#lib/ci/process.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";
import { workflowStatus } from "#lib/ci/status.ts";
import {
  getPipeline,
  listPipelines,
  loadWoodpeckerConfig,
  nonWarningPipelineErrors,
  pipelineUrl,
  woodpeckerJson,
  type WoodpeckerConfig,
  type WoodpeckerPipeline,
} from "#lib/woodpecker/ci.ts";

const COMMIT = /^[a-f\d]{40}$/iu;
const MAIN_REF = "refs/heads/main";
const MAIN_PUSH_WINDOW = 200;
const REQUIRED_WORKFLOWS = [
  "verify",
  "playwright-e2e",
  "images",
  "helm-push",
  "sites",
  "delivery-publish",
] as const;
const NativeName = z.string().regex(/^[\w.-]+$/u);
const QueueEntry = z.object({ repo_id: z.number().int().positive() });
const ActivePipeline = QueueEntry.extend({
  number: z.number().int().positive(),
  commit: z.string().regex(COMMIT),
  event: NativeName,
  status: z.enum(["pending", "running"]),
  started: z.number().int().nonnegative().optional(),
});
const NativeRepository = z.object({
  full_name: z.string(),
  default_branch: z.string(),
});

async function readQueue(config: WoodpeckerConfig) {
  const queue = z
    .array(z.unknown())
    .parse(await woodpeckerJson("/api/pipelines", config));
  return queue
    .filter((entry) => QueueEntry.parse(entry).repo_id === config.repoId)
    .map((entry) => ActivePipeline.parse(entry))
    .toSorted((left, right) => left.number - right.number);
}

async function readExactPush(head: string, config: WoodpeckerConfig) {
  const listed = await listPipelines(config, {
    event: "push",
    branch: "main",
    stopWhen: (entries) =>
      entries.length >= MAIN_PUSH_WINDOW ||
      entries.some((entry) => entry.commit === head && entry.ref === MAIN_REF),
  });
  const entry = listed.find(
    (candidate) => candidate.commit === head && candidate.ref === MAIN_REF,
  );
  if (entry === undefined) return null;
  const pipeline = await getPipeline(entry.number, config);
  assertMainIdentity(pipeline, entry);
  return pipeline;
}

function summarizeExactPush(
  pipeline: WoodpeckerPipeline,
  config: WoodpeckerConfig,
) {
  const workflows = pipeline.workflows.map(({ name, state }) => ({
    name: NativeName.parse(name),
    state: NativeName.parse(state),
  }));
  const allLanesSettled = workflows.every(
    ({ state }) => workflowStatus(state) === "HEALTHY" || state === "skipped",
  );
  const optionalBrowserLanes = [
    "playwright-apps-e2e",
    "playwright-media-e2e",
  ].filter((name) => workflows.some((lane) => lane.name === name));
  const required = [...REQUIRED_WORKFLOWS, ...optionalBrowserLanes];
  const incompleteWorkflows = required.filter(
    (name) =>
      !workflows.some((lane) => lane.name === name && lane.state === "success"),
  );
  return {
    number: pipeline.number,
    attempt: pipeline.rerun_count ?? 0,
    state: NativeName.parse(pipeline.status),
    url: pipelineUrl(pipeline, config),
    workflows,
    incompleteWorkflows,
    fullGreen:
      completedVerdict(pipeline) &&
      pipeline.status === "success" &&
      nonWarningPipelineErrors(pipeline).length === 0 &&
      allLanesSettled &&
      incompleteWorkflows.length === 0,
  };
}

export async function readFreezePlan(
  github: GitHubClient,
  woodpecker: WoodpeckerConfig,
  requestedHead?: string,
) {
  const head = await readMainTip(github);
  if (!COMMIT.test(head))
    throw new Error("GitHub did not return a full main SHA");
  if (requestedHead !== undefined && requestedHead !== head) {
    throw new Error(
      `Expected main at ${requestedHead}, now at ${head}. Replan for the current head.`,
    );
  }
  const [repository, exact, queue] = await Promise.all([
    woodpeckerJson(`/api/repos/${String(woodpecker.repoId)}`, woodpecker),
    readExactPush(head, woodpecker),
    readQueue(woodpecker),
  ]);
  const repo = NativeRepository.parse(repository);
  if (repo.full_name !== github.repo || repo.default_branch !== "main") {
    throw new Error(
      "Woodpecker repository does not match canonical GitHub main",
    );
  }
  if ((await readMainTip(github)) !== head) {
    throw new Error(
      "GitHub main changed while reading Woodpecker. Replan for the current head.",
    );
  }
  const competing = queue
    // The webhook may arrive between the history and queue reads.
    .filter((entry) => entry.event !== "push" || entry.commit !== head)
    .map((entry) => ({
      number: entry.number,
      headSha: entry.commit,
      event: entry.event,
      state: entry.status,
      startedAt: entry.started ?? null,
      url: pipelineUrl(entry, woodpecker),
    }));
  return {
    observedAt: new Date().toISOString(),
    headSha: head,
    woodpeckerRepoId: woodpecker.repoId,
    exactPush: exact === null ? null : summarizeExactPush(exact, woodpecker),
    competing,
    prompt: coordinationPrompt(head, woodpecker.repoId, exact?.number),
  };
}

function coordinationPrompt(head: string, repoId: number, pipeline?: number) {
  const protectedRun =
    pipeline === undefined
      ? "once the native push appears"
      : `Woodpecker #${String(pipeline)}`;
  return `Coordinate an authorized main CI stabilization freeze for ${head} (${protectedRun}). Keep local work and read-only diagnosis available.

1. Check \`toolkit incident check --system main-ci --json\` and \`toolkit forum list --json\`. Work through one incident commander and one linked Forum notice. Record the owner, exact SHA and native run, authorized scope, exceptions, and exit condition. Ask relevant agents to acknowledge the hold on merges, branch pushes, manual CI runs/retries, and new Delivery requests/activations. Locate active owners with \`hc ls --json\`. When authorized, use \`hc send <terminal> <message>\` for targeted notices and confirm receipt in Forum.
2. Keep Woodpecker admission open for the protected target. Use the competing pipeline list as inventory. Reread \`toolkit woodpecker pipeline queue\` and inspect each exact run with \`toolkit woodpecker pipeline ps ${String(repoId)} <pipeline>\` before any authorized cancellation. Confirm the owner and why the work is superseded or deferrable, including active workflows, unique publication and pending handoff. Preserve pushes at the protected SHA and useful or uncertain work. Cancel only explicitly authorized repository/pipeline IDs and read back their native terminal state.
3. Consider a temporary main lock only if change churn defeats the acknowledged hold and authorization covers the lock. Record existing protection, the exact setting and owner, and the specific exception for an authorized correction. Preserve other protections. If main changes, bind a new plan to the new canonical SHA and native push.
4. Consider pausing Delivery dispatch last, only if needed and authorized through Delivery recovery guidance. Record its existing state and owner. A Schedule pause stops new ticks. Already-started preclaims can still attempt claims. Check running rows, recovery intents, open native Temporal Workflows and Jobs/Pods. A self-hosted D8 preclaim or successor can require dispatch even with no running row. Keep dispatch enabled while the handoff is active or uncertain. A guarded successor can wait under an owned pause only after the operator verifies the recorded handoff and explicitly decides to keep dispatch paused. Let claimed work settle safely and respect independent holds.
5. Hold one foreground wait with \`toolkit ci wait --main --head ${head}\`. Then rerun \`toolkit ci freeze plan --head ${head}\` and confirm terminal full green on the current native push across Verify, the selected Playwright lanes, Images, Helm, Sites and Delivery publication. Restore only the temporary controls this owner changed, read back main protection and Delivery dispatch, publish the exact evidence and reopen normal work in Forum/Herdr.`;
}

export function formatFreezePlan(
  plan: Awaited<ReturnType<typeof readFreezePlan>>,
): string {
  const exact = plan.exactPush;
  const exactEvidence =
    exact === null
      ? ["Exact main push absent from recent native history."]
      : [
          `Exact main push #${String(exact.number)} attempt ${String(exact.attempt)} is ${exact.state} (${exact.url}).`,
          ...exact.workflows.map(({ name, state }) => `  ${name} ${state}`),
          `Terminal full green ${exact.fullGreen ? "yes" : "no"}.`,
        ];
  return [
    `Canonical main ${plan.headSha} observed ${plan.observedAt}`,
    ...exactEvidence,
    "",
    "Other pending or running Woodpecker pipelines in this repository.",
    ...(plan.competing.length === 0
      ? ["  None in this native queue snapshot."]
      : plan.competing.map(
          (entry) =>
            `  #${String(entry.number)} ${entry.event} ${entry.state} ${entry.headSha} (${entry.url})`,
        )),
    "",
    plan.prompt,
  ].join("\n");
}

/** Parses before `authenticate`, so help and bad flags need no credentials. */
export async function ciFreezeCommand(
  args: string[],
  authenticate?: () => Promise<void>,
): Promise<void> {
  const json = args.includes("--json");
  const secrets: string[] = [];
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        head: { type: "string" },
        json: { type: "boolean" },
      },
    });
    if (values.help === true || args.length === 0) {
      console.log(
        "toolkit ci freeze plan [--head <full SHA>] [--json]\nRead-only exact main evidence and an operator coordination checklist.",
      );
      return;
    }
    if (positionals.length !== 1 || positionals[0] !== "plan") {
      throw new Error("Expected ci freeze plan");
    }
    if (values.head !== undefined && !COMMIT.test(values.head)) {
      throw new Error(
        "--head must be a full 40-character hexadecimal commit SHA",
      );
    }
    await authenticate?.();
    const token = await githubToken();
    secrets.push(token);
    const woodpecker = await loadWoodpeckerConfig();
    secrets.push(woodpecker.token);
    const plan = await readFreezePlan(
      GitHubClient.shared(token),
      woodpecker,
      values.head?.toLowerCase(),
    );
    console.log(
      sanitizeText(
        json ? JSON.stringify(plan, null, 2) : formatFreezePlan(plan),
        secrets,
      ),
    );
  } catch (error) {
    reportCommandError(error, secrets, json);
  }
}
