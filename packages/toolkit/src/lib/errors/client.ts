import {
  IssueListItemSchema,
  type BulkUpdateIssuesResponse,
  type CreateTrackerIssueResponse,
  type IssueDetail,
  type IssueFilterTab,
  type IssueListItem,
  type IssueState,
  type OverviewResponse,
  type ProjectSummary,
  type ReleaseItem,
  type StacktraceResponse,
  type TrackerTriageEffort,
  type TrackerTriageImpact,
  type TrackerTriageUrgency,
} from "@shepherdjerred/errors/contract";
import type {
  EventDetail,
  EventListItem,
} from "@shepherdjerred/errors/event-contract";
import {
  collectCursorPages,
  errorsCall,
  type ErrorsRequestOptions,
} from "./http.ts";

/**
 * `toolkit errors` reads and writes through the errors console's tRPC
 * procedures; types come from the router, and the server validates every
 * input and output against the shared contract.
 */

export async function getOverview(
  options?: ErrorsRequestOptions,
): Promise<OverviewResponse> {
  return errorsCall(options, (client) => client.overview.get.query());
}

export async function getProjects(
  options?: ErrorsRequestOptions,
): Promise<ProjectSummary[]> {
  const response = await errorsCall(options, (client) =>
    client.projects.list.query(),
  );
  return response.items;
}

export async function getProject(
  idOrSlug: string,
  options?: ErrorsRequestOptions,
): Promise<ProjectSummary> {
  return errorsCall(options, (client) =>
    client.projects.get.query({ idOrSlug }),
  );
}

export type ErrorsIssuesQuery = {
  readonly project?: string | undefined;
  readonly tab?: IssueFilterTab | undefined;
  readonly state?: IssueState | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly all?: boolean | undefined;
  readonly maxPages?: number | undefined;
};

export async function getIssues(
  query: ErrorsIssuesQuery = {},
  options?: ErrorsRequestOptions,
): Promise<IssueListItem[]> {
  const filter = {
    ...(query.project !== undefined && query.project.length > 0
      ? { project: query.project }
      : {}),
    ...(query.tab === undefined ? {} : { tab: query.tab }),
    ...(query.state === undefined ? {} : { state: query.state }),
    ...(query.q !== undefined && query.q.length > 0 ? { q: query.q } : {}),
  };
  return collectCursorPages({
    fetchPage: (page) =>
      errorsCall(options, (client) =>
        client.issues.list.query({ ...filter, ...page }),
      ),
    followCursors: query.all === true || query.limit !== undefined,
    limit: query.limit,
    maxPages: query.maxPages,
  });
}

export async function getIssue(
  id: string,
  options?: ErrorsRequestOptions,
): Promise<IssueDetail> {
  return errorsCall(options, (client) => client.issues.get.query({ id }));
}

export async function getIssueEvents(
  issueId: string,
  query: {
    readonly limit?: number | undefined;
    readonly maxPages?: number | undefined;
  } = {},
  options?: ErrorsRequestOptions,
): Promise<EventListItem[]> {
  return collectCursorPages({
    fetchPage: (page) =>
      errorsCall(options, (client) =>
        client.issues.events.query({ id: issueId, ...page }),
      ),
    followCursors: query.limit !== undefined,
    limit: query.limit,
    maxPages: query.maxPages,
  });
}

export async function getEvent(
  eventId: string,
  options?: ErrorsRequestOptions,
): Promise<EventDetail> {
  return errorsCall(options, (client) =>
    client.events.get.query({ id: eventId }),
  );
}

/** The event's LLM-ready Markdown stacktrace. */
export async function getEventStacktrace(
  eventId: string,
  options?: ErrorsRequestOptions,
): Promise<string> {
  const stacktrace = await getEventStacktraceJson(eventId, options);
  return stacktrace.stacktraceMd;
}

export async function getEventStacktraceJson(
  eventId: string,
  options?: ErrorsRequestOptions,
): Promise<StacktraceResponse> {
  return errorsCall(options, (client) =>
    client.events.stacktrace.query({ id: eventId }),
  );
}

export async function getReleases(
  project?: string,
  options?: ErrorsRequestOptions,
): Promise<ReleaseItem[]> {
  const response = await errorsCall(options, (client) =>
    client.releases.list.query(
      project !== undefined && project.length > 0 ? { project } : {},
    ),
  );
  return response.items;
}

export type UpdateIssuesStateArgs = {
  readonly ids: readonly string[];
  readonly state: IssueState;
  readonly resolvedInRelease?: string | undefined;
};

export async function updateIssuesState(
  args: UpdateIssuesStateArgs,
  options?: ErrorsRequestOptions,
): Promise<BulkUpdateIssuesResponse> {
  const { ids, state, resolvedInRelease } = args;
  const singleId = ids[0];
  if (singleId === undefined) {
    throw new Error("At least one issue UUID is required");
  }
  const releaseField =
    resolvedInRelease !== undefined && resolvedInRelease.length > 0
      ? { resolvedInRelease }
      : {};
  if (ids.length === 1) {
    const updated = await errorsCall(options, (client) =>
      client.issues.updateState.mutate({
        id: singleId,
        state,
        ...releaseField,
      }),
    );
    // The list row only, as the bulk path returns.
    return { updatedCount: 1, items: [IssueListItemSchema.parse(updated)] };
  }
  return errorsCall(options, (client) =>
    client.issues.bulkUpdate.mutate({ ids: [...ids], state, ...releaseField }),
  );
}

export type CreateTrackerIssueArgs = {
  readonly title?: string | undefined;
  readonly urgency?: TrackerTriageUrgency | undefined;
  readonly impact?: TrackerTriageImpact | undefined;
  readonly effort?: TrackerTriageEffort | undefined;
};

export async function createTrackerIssue(
  issueId: string,
  args: CreateTrackerIssueArgs = {},
  options?: ErrorsRequestOptions,
): Promise<CreateTrackerIssueResponse> {
  return errorsCall(options, (client) =>
    client.issues.createTrackerIssue.mutate({
      id: issueId,
      ...(args.title !== undefined && args.title.length > 0
        ? { title: args.title }
        : {}),
      ...(args.urgency === undefined ? {} : { urgency: args.urgency }),
      ...(args.impact === undefined ? {} : { impact: args.impact }),
      ...(args.effort === undefined ? {} : { effort: args.effort }),
    }),
  );
}
