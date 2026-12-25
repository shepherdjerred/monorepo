import { ApplicationFailure } from "@temporalio/common";
import {
  NIGHTLY_RED_OWNER,
  type ExtendedVerifyNightReport,
  type ExtendedVerifyReportOutcome,
} from "#shared/ci-extended-verify.ts";
import {
  NIGHTLY_RED_LABEL,
  reportedNights,
  streakClosingBody,
  streakCommentBody,
  streakIssueBody,
  streakIssueTitle,
} from "./report-format.ts";
import {
  trackerClient,
  trackerRejectedContract,
  trackerRunnerActor,
  trackerWritesPaused,
  type TrackerRunnerActor,
} from "#activities/maintenance/tracker-client.ts";

const TEAM = "AI";
const PROJECT = "ci-verification";
const OPEN_STATE_TYPES = ["triage", "backlog", "unstarted", "started"];

export type StreakIssue = {
  identifier: string;
  number: number;
  description: string;
};

/** The Tracker operations a red streak needs; tests substitute an in-memory one. */
export type StreakTracker = {
  /** Open issues carrying the streak label, oldest first. */
  openStreakIssues: () => Promise<StreakIssue[]>;
  commentBodies: (identifier: string) => Promise<string[]>;
  createIssue: (issue: {
    title: string;
    description: string;
  }) => Promise<string>;
  comment: (identifier: string, body: string) => Promise<void>;
  complete: (identifier: string) => Promise<void>;
};

async function nightsOn(tracker: StreakTracker, issue: StreakIssue) {
  return reportedNights([
    issue.description,
    ...(await tracker.commentBodies(issue.identifier)),
  ]);
}

/**
 * One open issue per red streak. A red night creates it or comments on it, a
 * green night comments and completes it. Each write carries the pipeline's
 * marker, so a retried or replayed report finds its own earlier write and
 * stops, and never creates a second issue or comment.
 */
export async function reportNightToTracker(
  tracker: StreakTracker,
  report: ExtendedVerifyNightReport,
): Promise<ExtendedVerifyReportOutcome> {
  const pipeline = report.evidence.night.pipeline;
  const listed = await tracker.openStreakIssues();
  const open = listed.toSorted((a, b) => a.number - b.number);
  if (report.verdict === "green") {
    if (open.length === 0)
      return { action: "none", detail: "no open streak issue" };
    const closed: string[] = [];
    for (const issue of open) {
      const nights = await nightsOn(tracker, issue);
      // A retry for an older green run must not end a streak that a later
      // night recorded on this issue is still extending.
      if ([...nights.keys()].some((recorded) => recorded > pipeline)) continue;
      if (!nights.has(pipeline))
        await tracker.comment(
          issue.identifier,
          streakClosingBody(report, nights),
        );
      await tracker.complete(issue.identifier);
      closed.push(issue.identifier);
    }
    return closed.length === 0
      ? {
          action: "none",
          detail: `a later night is recorded on ${open.map((issue) => issue.identifier).join(", ")}; pipeline ${pipeline.toString()} does not end that streak`,
        }
      : { action: "closed", issue: closed.join(", ") };
  }
  const [issue, ...others] = open;
  if (issue === undefined)
    return {
      action: "created",
      issue: await tracker.createIssue({
        title: streakIssueTitle(report),
        description: streakIssueBody(report),
      }),
    };
  const nights = await nightsOn(tracker, issue);
  if (nights.has(pipeline))
    return { action: "already-reported", issue: issue.identifier };
  await tracker.comment(
    issue.identifier,
    streakCommentBody(report, {
      nights,
      others: others.map((other) => other.identifier),
    }),
  );
  return { action: "commented", issue: issue.identifier };
}

const signal = () => AbortSignal.timeout(30_000);

/** The live Tracker, written as this Workflow run's runner actor. */
export function liveStreakTracker(actor: TrackerRunnerActor): StreakTracker {
  const client = trackerClient();
  return {
    async openStreakIssues() {
      const page = await client.issues.list.query(
        {
          teamKey: TEAM,
          labels: [NIGHTLY_RED_LABEL],
          states: OPEN_STATE_TYPES,
          sort: "number",
          dir: "asc",
          limit: 100,
        },
        { signal: signal() },
      );
      return page.items.map(({ identifier, number, description }) => ({
        identifier,
        number,
        description,
      }));
    },
    async commentBodies(identifier) {
      const comments = await client.comments.list.query(
        { identifier },
        { signal: signal() },
      );
      return comments.map((comment) => comment.body);
    },
    async createIssue({ title, description }) {
      const issue = await client.issues.create.mutate(
        {
          actor,
          teamKey: TEAM,
          title,
          description,
          labels: [NIGHTLY_RED_LABEL, "Bug"],
          urgency: "high",
          impact: "high",
          projectSlug: PROJECT,
          assigneeKey: NIGHTLY_RED_OWNER,
        },
        { signal: signal() },
      );
      return issue.identifier;
    },
    async comment(identifier, body) {
      await client.comments.create.mutate(
        { actor, identifier, body },
        { signal: signal() },
      );
    },
    async complete(identifier) {
      await client.issues.update.mutate(
        { actor, identifier, stateType: "completed" },
        { signal: signal() },
      );
    },
  };
}

export function createCiExtendedVerifyReportActivities(
  tracker: (actor: TrackerRunnerActor) => StreakTracker,
) {
  return {
    /**
     * Runs on the infra queue: only infra workers reach Tracker. Paused
     * Tracker writes are a recorded outcome; a missing streak label or any
     * other rejected request fails loudly and is not retried.
     */
    async reportExtendedVerifyNight(
      report: ExtendedVerifyNightReport,
    ): Promise<ExtendedVerifyReportOutcome> {
      const actor = trackerRunnerActor(
        "Temporal nightly extended verify",
        "CiExtendedVerifyReportContextError",
      );
      try {
        return await reportNightToTracker(tracker(actor), report);
      } catch (error) {
        if (trackerWritesPaused(error))
          return { action: "paused", detail: "Tracker writes are paused" };
        if (trackerRejectedContract(error))
          throw ApplicationFailure.nonRetryable(
            `Tracker rejected the nightly report: ${error instanceof Error ? error.message : String(error)}`,
            "CiExtendedVerifyReportContractError",
          );
        throw error;
      }
    },
  };
}

export const ciExtendedVerifyReportActivities =
  createCiExtendedVerifyReportActivities(liveStreakTracker);
export type CiExtendedVerifyReportActivities =
  typeof ciExtendedVerifyReportActivities;
