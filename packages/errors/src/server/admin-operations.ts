import {
  runBugsinkImport,
  type FetchLike,
} from "#infrastructure/bugsink-importer.ts";
import type { ErrorsRepository } from "#infrastructure/repository-types.ts";
import type { TrackerIssueClient } from "#infrastructure/tracker-client.ts";
import {
  DEFAULT_TAILNET_CONSOLE_URL,
  type BugsinkImportRequest,
  type BugsinkImportResult,
  type CreateTrackerIssueInput,
  type CreateTrackerIssueResponse,
  type IssueDetail,
  type IssueListItem,
  type UpdateIssueStateInput,
} from "#shared/contract.ts";

/** What the admin API needs, whether it is called over REST or tRPC. */
export type AdminApiDeps = {
  readonly repo: ErrorsRepository;
  readonly trackerClient: TrackerIssueClient | null;
  readonly trackerCreationEnabled: () => Promise<boolean>;
  readonly machineToken?: string | undefined;
  readonly consolePublicOrigin?: string | undefined;
  readonly bugsinkImportUrl?: string | undefined;
  readonly bugsinkImportToken?: string | undefined;
  readonly bugsinkFetchFn?: FetchLike | undefined;
};

export type AdminFailureKind =
  | "not_found"
  | "conflict"
  | "forbidden"
  | "unavailable"
  | "invalid";

/**
 * An expected refusal from an admin operation. REST answers it with the
 * matching status, tRPC with the matching error code; the message is the
 * same either way.
 */
export class AdminOperationError extends Error {
  override readonly name = "AdminOperationError";
  readonly kind: AdminFailureKind;
  /** The issue as it stands, on a revision conflict. */
  readonly current: IssueListItem | undefined;

  constructor(
    kind: AdminFailureKind,
    message: string,
    current?: IssueListItem,
  ) {
    super(message);
    this.kind = kind;
    this.current = current;
  }
}

function buildTrackerDescription(
  issue: IssueDetail,
  consoleOrigin: string,
): string {
  const issueUrl = `${consoleOrigin.replace(/\/+$/u, "")}/issues/${issue.id}`;
  const headerLines = [
    `Error issue in **${issue.projectName}** (\`${issue.projectSlug}\`): [open in Errors console](${issueUrl})`,
    "",
    `- **Exception:** \`${issue.type}\`: ${issue.value}`,
    `- **Events:** ${String(issue.digestedEventCount)} (first seen ${issue.firstSeen}, last seen ${issue.lastSeen})`,
  ];
  if (issue.transaction.length > 0) {
    headerLines.push(`- **Transaction:** \`${issue.transaction}\``);
  }
  const stacktraceMd = issue.latestEvent?.stacktraceMd ?? "";
  if (stacktraceMd.trim().length > 0) {
    headerLines.push("", "---", "", stacktraceMd.trim());
  }
  return headerLines.join("\n");
}

/** Tracker issues can be filed: the flag is on and a client is configured. */
export async function requireTrackerClient(
  deps: AdminApiDeps,
): Promise<TrackerIssueClient> {
  if (!(await deps.trackerCreationEnabled())) {
    throw new AdminOperationError(
      "forbidden",
      "Tracker issue creation is currently disabled.",
    );
  }
  if (deps.trackerClient === null) {
    throw new AdminOperationError(
      "unavailable",
      "Tracker client is not configured.",
    );
  }
  return deps.trackerClient;
}

/**
 * Files a Tracker `AI` issue for an error issue, or returns the one already
 * linked (`created: false`).
 */
export async function linkTrackerIssue(
  deps: AdminApiDeps,
  trackerClient: TrackerIssueClient,
  issueId: string,
  input: CreateTrackerIssueInput,
): Promise<CreateTrackerIssueResponse> {
  const existing = await deps.repo.getIssue(issueId);
  if (existing === null) {
    throw new AdminOperationError("not_found", "Issue not found.");
  }

  if (existing.trackerIssueIdentifier !== null) {
    const { fingerprints: _f, latestEvent: _e, ...issueItem } = existing;
    return {
      trackerIssueIdentifier: existing.trackerIssueIdentifier,
      trackerUrl: trackerClient.issueUrlForIdentifier(
        existing.trackerIssueIdentifier,
      ),
      created: false,
      issue: issueItem,
    };
  }

  const defaultTitle =
    `${existing.projectName}: ${existing.type}: ${existing.value}`.slice(
      0,
      280,
    );
  const created = await trackerClient.createIssue({
    title: input.title ?? defaultTitle,
    description: buildTrackerDescription(
      existing,
      deps.consolePublicOrigin ?? DEFAULT_TAILNET_CONSOLE_URL,
    ),
    urgency: input.urgency,
    impact: input.impact,
    effort: input.effort,
  });

  const updated = await deps.repo.setTrackerIssue(
    existing.id,
    created.identifier,
  );
  if (updated === null) {
    throw new AdminOperationError("not_found", "Issue not found.");
  }
  return {
    trackerIssueIdentifier: created.identifier,
    trackerUrl: created.url,
    created: true,
    issue: updated,
  };
}

/** Moves an issue to a new state, refusing a stale `expectedRevision`. */
export async function updateIssueState(
  deps: AdminApiDeps,
  issueId: string,
  input: UpdateIssueStateInput,
): Promise<IssueDetail> {
  const result = await deps.repo.updateIssueState(issueId, input);
  if (result.status === "not_found") {
    throw new AdminOperationError("not_found", "Issue not found.");
  }
  if (result.status === "conflict") {
    throw new AdminOperationError(
      "conflict",
      "Issue revision conflict.",
      result.current,
    );
  }
  const detail = await deps.repo.getIssue(issueId);
  if (detail === null) {
    throw new AdminOperationError("not_found", "Issue not found.");
  }
  return detail;
}

/** Runs the Bugsink import against the configured (or requested) source. */
export async function importBugsink(
  deps: AdminApiDeps,
  request: BugsinkImportRequest,
): Promise<BugsinkImportResult> {
  const baseUrl = request.baseUrl ?? deps.bugsinkImportUrl;
  const token = deps.bugsinkImportToken;
  if (baseUrl === undefined || token === undefined) {
    throw new AdminOperationError(
      "invalid",
      "BUGSINK_IMPORT_URL and BUGSINK_IMPORT_TOKEN must be configured for Bugsink import.",
    );
  }
  return runBugsinkImport({
    baseUrl,
    token,
    repo: deps.repo,
    dryRun: request.dryRun,
    concurrency: request.concurrency,
    projectId: request.projectId,
    fetchFn: deps.bugsinkFetchFn,
  });
}
