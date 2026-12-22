import { ApplicationFailure } from "@temporalio/common";
import {
  trackerClient,
  trackerRejectedContract,
  trackerWritesPaused,
  type TrackerRunnerActor,
} from "#activities/maintenance/tracker-client.ts";
import {
  CI_BUDGET_TITLE_PREFIX,
  hasBudgetIssueMarker,
  hasBudgetWeekMarker,
} from "./markdown.ts";
import type {
  CiBudgetBreach,
  CiBudgetEvaluation,
  CiBudgetTrackerAction,
  CiBudgetTriageEffort,
  CiBudgetTriageImpact,
  CiBudgetTriageUrgency,
} from "./types.ts";

const TEAM_KEY = "AI";
const PROJECT_SLUG = "ci-verification";
const OPEN_STATE_TYPES = ["triage", "backlog", "unstarted", "started"];
const TRACKER_TIMEOUT_MS = 15_000;

export type OpenBudgetIssue = {
  readonly identifier: string;
  readonly number: number;
  readonly title: string;
  readonly description: string;
};

export type CiBudgetTracker = {
  readonly listOpenBudgetIssues: () => Promise<readonly OpenBudgetIssue[]>;
  readonly listCommentBodies: (
    identifier: string,
  ) => Promise<readonly string[]>;
  readonly createIssue: (input: {
    readonly title: string;
    readonly description: string;
    readonly urgency: CiBudgetTriageUrgency;
    readonly impact: CiBudgetTriageImpact;
    readonly effort: CiBudgetTriageEffort;
  }) => Promise<string>;
  readonly upvoteIssue: (identifier: string, note: string) => Promise<void>;
  readonly commentOnIssue: (identifier: string, body: string) => Promise<void>;
};

export function findMatchingBudgetIssue(
  openIssues: readonly OpenBudgetIssue[],
  breach: CiBudgetBreach,
): OpenBudgetIssue | undefined {
  const ordered = openIssues.toSorted(
    (left, right) => left.number - right.number,
  );
  const byMarker = ordered.find((issue) =>
    hasBudgetIssueMarker(issue.description, breach.dedupeKey),
  );
  if (byMarker !== undefined) return byMarker;
  return ordered.find((issue) => issue.title === breach.title);
}

async function syncSingleBreach(
  tracker: CiBudgetTracker,
  openIssues: readonly OpenBudgetIssue[],
  breach: CiBudgetBreach,
  isoWeek: string,
): Promise<CiBudgetTrackerAction> {
  const existing = findMatchingBudgetIssue(openIssues, breach);
  if (existing === undefined) {
    const identifier = await tracker.createIssue({
      title: breach.title,
      description: breach.issueBodyMarkdown,
      urgency: breach.urgency,
      impact: breach.impact,
      effort: breach.effort,
    });
    return {
      category: breach.category,
      dedupeKey: breach.dedupeKey,
      action: "created",
      issue: identifier,
    };
  }

  const voteNote = `Weekly CI budget audit (${isoWeek}): ${breach.summary}`;
  await tracker.upvoteIssue(existing.identifier, voteNote);
  const commentBodies = await tracker.listCommentBodies(existing.identifier);
  const alreadyCommentedThisWeek = hasBudgetWeekMarker(
    [existing.description, ...commentBodies],
    breach.dedupeKey,
    isoWeek,
  );
  if (alreadyCommentedThisWeek) {
    return {
      category: breach.category,
      dedupeKey: breach.dedupeKey,
      action: "upvoted-already-commented-this-week",
      issue: existing.identifier,
    };
  }
  await tracker.commentOnIssue(
    existing.identifier,
    breach.weeklyCommentMarkdown,
  );
  return {
    category: breach.category,
    dedupeKey: breach.dedupeKey,
    action: "upvoted-and-commented",
    issue: existing.identifier,
  };
}

/**
 * Idempotently files or upvotes+comments Tracker AI issues for each budget breach.
 * Zero breaches performs zero Tracker calls.
 */
export async function syncBreachesToTracker(
  tracker: CiBudgetTracker,
  evaluation: CiBudgetEvaluation,
): Promise<{
  readonly trackerWritesPaused: boolean;
  readonly actions: readonly CiBudgetTrackerAction[];
}> {
  if (evaluation.breaches.length === 0) {
    return { trackerWritesPaused: false, actions: [] };
  }

  const actions: CiBudgetTrackerAction[] = [];
  const openIssues = await tracker.listOpenBudgetIssues();

  for (const breach of evaluation.breaches) {
    try {
      actions.push(
        await syncSingleBreach(tracker, openIssues, breach, evaluation.isoWeek),
      );
    } catch (error) {
      if (trackerWritesPaused(error)) {
        actions.push({
          category: breach.category,
          dedupeKey: breach.dedupeKey,
          action: "paused",
          detail: "Tracker writes are paused",
        });
        return { trackerWritesPaused: true, actions };
      }
      if (trackerRejectedContract(error)) {
        throw ApplicationFailure.nonRetryable(
          `Tracker rejected CI budget audit write for ${breach.dedupeKey}: ${error instanceof Error ? error.message : String(error)}`,
          "CiBudgetAuditTrackerContractError",
        );
      }
      throw error;
    }
  }

  return { trackerWritesPaused: false, actions };
}

function callSignal(parent: AbortSignal): AbortSignal {
  return AbortSignal.any([parent, AbortSignal.timeout(TRACKER_TIMEOUT_MS)]);
}

/** Live private in-cluster Tracker client bound to this Workflow run's runner actor. */
export function liveCiBudgetTracker(
  actor: TrackerRunnerActor,
  signal: AbortSignal,
): CiBudgetTracker {
  const client = trackerClient();
  return {
    async listOpenBudgetIssues() {
      const page = await client.issues.list.query(
        {
          teamKey: TEAM_KEY,
          states: OPEN_STATE_TYPES,
          search: CI_BUDGET_TITLE_PREFIX,
          sort: "number",
          dir: "asc",
          limit: 100,
        },
        { signal: callSignal(signal) },
      );
      return page.items.map(({ identifier, number, title, description }) => ({
        identifier,
        number,
        title,
        description,
      }));
    },
    async listCommentBodies(identifier) {
      const comments = await client.comments.list.query(
        { identifier },
        { signal: callSignal(signal) },
      );
      return comments.map((comment) => comment.body);
    },
    async createIssue({ title, description, urgency, impact, effort }) {
      const issue = await client.issues.create.mutate(
        {
          actor,
          teamKey: TEAM_KEY,
          projectSlug: PROJECT_SLUG,
          kind: "improvement",
          title,
          description,
          urgency,
          impact,
          effort,
        },
        { signal: callSignal(signal) },
      );
      return issue.identifier;
    },
    async upvoteIssue(identifier, note) {
      await client.votes.cast.mutate(
        { actor, identifier, note },
        { signal: callSignal(signal) },
      );
    },
    async commentOnIssue(identifier, body) {
      await client.comments.create.mutate(
        { actor, identifier, body },
        { signal: callSignal(signal) },
      );
    },
  };
}
