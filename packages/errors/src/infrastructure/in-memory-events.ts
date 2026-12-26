import type { InMemoryStore } from "#infrastructure/in-memory-store.ts";
import { getInMemorySourceMapsForRelease } from "#infrastructure/in-memory-verification.ts";
import { paginateWithIdCursor } from "#infrastructure/repository-aggregates.ts";
import {
  findIssueInMap,
  toEventDetail,
  toEventListItem,
  toIssueListItem,
} from "#infrastructure/repository-helpers.ts";
import type { EventListOptions } from "#infrastructure/repository-types.ts";
import type { IssueDetail } from "#shared/contract.ts";
import type { EventDetail, EventListResponse } from "#shared/event-contract.ts";

export function listInMemoryEvents(
  store: InMemoryStore,
  issueId: string,
  listOptions?: EventListOptions,
): EventListResponse | null {
  const issue = findIssueInMap(store.issues, issueId);
  if (issue === null) {
    return null;
  }
  const limit = Math.min(200, Math.max(1, listOptions?.limit ?? 50));
  const rows = [...store.events.values()]
    .filter((e) => e.issueId === issue.id)
    .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
  const { page, nextCursor } = paginateWithIdCursor(
    rows,
    listOptions?.cursor,
    limit,
  );
  return {
    items: page.map((row) => toEventListItem(row)),
    nextCursor,
  };
}

export function getInMemoryEvent(
  store: InMemoryStore,
  idOrEventId: string,
): EventDetail | null {
  const event =
    store.events.get(idOrEventId) ??
    [...store.events.values()]
      .filter((e) => e.eventId === idOrEventId)
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())[0];
  const project =
    event === undefined ? undefined : store.projects.get(event.projectId);
  if (event === undefined || project === undefined) {
    return null;
  }
  const sourceMaps =
    event.release === null
      ? []
      : getInMemorySourceMapsForRelease(store, event.projectId, event.release);
  return toEventDetail(event, project, sourceMaps);
}

export function getInMemoryIssue(
  store: InMemoryStore,
  id: string,
): IssueDetail | null {
  const issue = findIssueInMap(store.issues, id);
  if (issue === null) {
    return null;
  }
  const project = store.projects.get(issue.projectId);
  if (project === undefined) {
    return null;
  }
  const fps = [...store.fingerprints.values()]
    .filter((f) => f.issueId === issue.id)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((f) => f.fingerprint);
  const latestEvent = [...store.events.values()]
    .filter((e) => e.issueId === issue.id)
    .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())[0];
  const sourceMaps =
    latestEvent !== undefined && latestEvent.release !== null
      ? getInMemorySourceMapsForRelease(
          store,
          latestEvent.projectId,
          latestEvent.release,
        )
      : [];
  return {
    ...toIssueListItem(issue, project),
    fingerprints: fps,
    latestEvent:
      latestEvent === undefined
        ? null
        : toEventDetail(latestEvent, project, sourceMaps),
  };
}
