import { AgentKeySchema } from "@shepherdjerred/agent-identity/schema";
import { EnqueueWakeupOutputSchema } from "@shepherdjerred/agent-identity/wakeup-contract";
import {
  experimentDisplayRef,
  experimentHubUrl,
  type OpsDueExperiment,
  type OpsExperimentsReviewSummary,
} from "@shepherdjerred/ops-model/experiments.ts";
import { temporalOwnerWakeupEnabled } from "#config/owner-wakeups.ts";
import {
  fetchAgentsMutation,
  type HttpTarget,
} from "#activities/ops/agents/delivery-sync-http.ts";

export const DEFAULT_MAX_EXPERIMENT_NUDGES = 20;
export const DEFAULT_EXPERIMENT_NUDGE_TTL_SECONDS = 86_400;

const PACIFIC_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function pacificDateString(now: Date): string {
  return PACIFIC_DATE.format(now);
}

/**
 * Positive 31-bit integer identifying the experiment for `AgentWakeup.prNumber`.
 * Prefers the numeric suffix of `EXP-N`; falls back to a deterministic positive
 * FNV-1a hash of the UUID when an identifier is absent.
 */
export function experimentWakeupNumber(
  experiment: Pick<OpsDueExperiment, "id" | "identifier">,
): number {
  const match =
    experiment.identifier === undefined
      ? null
      : /^EXP-([1-9]\d*)$/iu.exec(experiment.identifier.trim());
  if (match?.[1] !== undefined) {
    const parsed = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 2_147_483_647) {
      return parsed;
    }
  }
  let hash = 2_166_136_261;
  for (let i = 0; i < experiment.id.length; i += 1) {
    hash ^= experiment.id.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  const positive = hash & 2_147_483_647;
  return positive === 0 ? 1 : positive;
}

export function buildDueExperimentNudgeMessage(
  experiment: OpsDueExperiment,
): string {
  const ref = experimentDisplayRef(experiment);
  const url = experimentHubUrl(ref);
  const dueStatus =
    experiment.overdueDays > 0
      ? `${String(experiment.overdueDays)}d overdue (due ${experiment.reviewDate})`
      : `due today (${experiment.reviewDate})`;
  const evidenceClause =
    experiment.evidenceCount === 0
      ? "0 evidence entries recorded. Collect measurements (`toolkit experiments evidence`), review (`toolkit experiments review`), or hand off (`toolkit experiments handoff --to <actor>`)."
      : `${String(experiment.evidenceCount)} evidence ${experiment.evidenceCount === 1 ? "entry" : "entries"} recorded. Record a review decision (\`toolkit experiments review\`), extend, or hand off.`;
  return `Experiment ${ref} ("${experiment.title}") is ${dueStatus} with ${evidenceClause} ${url}`;
}

export type ExperimentNudgeSummary = {
  readonly enabled: boolean;
  readonly scanned: number;
  readonly enqueued: number;
  readonly deduplicated: number;
  readonly suppressed: number;
  readonly cachedLocally: number;
  readonly nonAgentOwner: number;
  readonly warnings: readonly string[];
};

export type NudgeDueExperimentOwnersOptions = {
  readonly summary: OpsExperimentsReviewSummary;
  readonly today: string;
  readonly agentsTarget: HttpTarget;
  readonly ownerWakeupEnabled?: boolean | undefined;
  readonly maxNudges?: number | undefined;
  readonly ttlSeconds?: number | undefined;
  /** Process-local dedupe map (`<id>:<owner>` -> Pacific `YYYY-MM-DD`). */
  readonly seenByDay?: Map<string, string> | undefined;
};

function pruneStaleSeenEntries(
  seenByDay: Map<string, string> | undefined,
  today: string,
): void {
  if (seenByDay === undefined) return;
  for (const [key, day] of seenByDay) {
    if (day !== today) seenByDay.delete(key);
  }
}

type NudgeOutcome =
  | "enqueued"
  | "deduplicated"
  | "suppressed"
  | "cached"
  | "non-agent"
  | "failed";

async function enqueueSingleExperimentNudge(params: {
  readonly experiment: OpsDueExperiment;
  readonly today: string;
  readonly agentsTarget: HttpTarget;
  readonly ttlSeconds: number;
  readonly seenByDay: Map<string, string> | undefined;
  readonly warnings: string[];
}): Promise<NudgeOutcome> {
  const parsedOwner = AgentKeySchema.safeParse(params.experiment.owner);
  if (!parsedOwner.success) return "non-agent";
  const agentKey = parsedOwner.data;
  const cacheKey = `${params.experiment.id}:${agentKey}`;
  if (params.seenByDay?.get(cacheKey) === params.today) return "cached";
  const ref = experimentDisplayRef(params.experiment);
  try {
    const result = await fetchAgentsMutation(
      params.agentsTarget,
      "wakeups.enqueue",
      {
        agentKey,
        prNumber: experimentWakeupNumber(params.experiment),
        eventKind: "experiment-due-review",
        headSha: params.experiment.id,
        baseSha: `due:${params.today}`,
        message: buildDueExperimentNudgeMessage(params.experiment),
        metadata: {
          experimentId: params.experiment.id,
          ...(params.experiment.identifier === undefined
            ? {}
            : { identifier: params.experiment.identifier }),
          title: params.experiment.title,
          reviewDate: params.experiment.reviewDate,
          evidenceCount: params.experiment.evidenceCount,
          overdueDays: params.experiment.overdueDays,
          url: experimentHubUrl(ref),
        },
        ttlSeconds: params.ttlSeconds,
      },
      EnqueueWakeupOutputSchema,
    );
    params.seenByDay?.set(cacheKey, params.today);
    if (result.suppressed) return "suppressed";
    return result.deduplicated ? "deduplicated" : "enqueued";
  } catch (error: unknown) {
    params.warnings.push(
      `Failed experiment-due-review wakeup for ${ref} (${agentKey}): ${error instanceof Error ? error.message : String(error)}`,
    );
    return "failed";
  }
}

/**
 * Enqueues bounded, per-day deduplicated `experiment-due-review` wakeups in
 * `packages/agents` for due experiments owned by registered agent actor keys.
 * Human owners (non-agent keys) are skipped cleanly because they receive the
 * enriched Ops Snapshot signal and daily digest.
 */
export async function nudgeDueExperimentOwners(
  options: NudgeDueExperimentOwnersOptions,
): Promise<ExperimentNudgeSummary> {
  const enabled =
    options.ownerWakeupEnabled ?? (await temporalOwnerWakeupEnabled());
  const warnings: string[] = [];
  if (!enabled) {
    return {
      enabled: false,
      scanned: 0,
      enqueued: 0,
      deduplicated: 0,
      suppressed: 0,
      cachedLocally: 0,
      nonAgentOwner: 0,
      warnings,
    };
  }

  pruneStaleSeenEntries(options.seenByDay, options.today);
  const limit = Math.max(0, options.maxNudges ?? DEFAULT_MAX_EXPERIMENT_NUDGES);
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_EXPERIMENT_NUDGE_TTL_SECONDS;
  const candidates = options.summary.dueExperiments.slice(0, limit);

  const counts = {
    enqueued: 0,
    deduplicated: 0,
    suppressed: 0,
    cachedLocally: 0,
    nonAgentOwner: 0,
  };
  for (const experiment of candidates) {
    const outcome = await enqueueSingleExperimentNudge({
      experiment,
      today: options.today,
      agentsTarget: options.agentsTarget,
      ttlSeconds,
      seenByDay: options.seenByDay,
      warnings,
    });
    switch (outcome) {
      case "enqueued":
        counts.enqueued += 1;
        break;
      case "deduplicated":
        counts.deduplicated += 1;
        break;
      case "suppressed":
        counts.suppressed += 1;
        break;
      case "cached":
        counts.cachedLocally += 1;
        break;
      case "non-agent":
        counts.nonAgentOwner += 1;
        break;
      case "failed":
        break;
    }
  }

  return {
    enabled: true,
    scanned: candidates.length,
    ...counts,
    warnings,
  };
}

/**
 * Best-effort wrapper invoked from `collectOpsExperiments` so wakeup failures
 * or unconfigured Agents credentials never disrupt Ops Snapshot ingestion.
 */
export async function nudgeDueExperimentOwnersSafely(options: {
  readonly summary: OpsExperimentsReviewSummary;
  readonly today: string;
  readonly agentsTarget: HttpTarget | null;
  readonly ownerWakeupEnabled?: boolean | undefined;
  readonly seenByDay?: Map<string, string> | undefined;
}): Promise<ExperimentNudgeSummary | null> {
  if (
    options.agentsTarget === null ||
    options.summary.dueExperiments.length === 0
  ) {
    return null;
  }
  try {
    const result = await nudgeDueExperimentOwners({
      summary: options.summary,
      today: options.today,
      agentsTarget: options.agentsTarget,
      ownerWakeupEnabled: options.ownerWakeupEnabled,
      seenByDay: options.seenByDay,
    });
    if (result.warnings.length > 0) {
      console.warn(
        JSON.stringify({
          component: "ops.experiments.nudges",
          msg: "Some due-experiment owner wakeups failed",
          today: options.today,
          enqueued: result.enqueued,
          warnings: result.warnings,
        }),
      );
    }
    return result;
  } catch (error: unknown) {
    console.warn(
      JSON.stringify({
        component: "ops.experiments.nudges",
        msg: "Due-experiment owner wakeup pass failed",
        today: options.today,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return null;
  }
}
