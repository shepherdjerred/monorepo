import type { InMemoryStore } from "#infrastructure/in-memory-store.ts";
import { paginateWithIdCursor } from "#infrastructure/repository-aggregates.ts";
import {
  findIssueInMap,
  toEventDetail,
  toEventListItem,
} from "#infrastructure/repository-helpers.ts";
import type { EventListOptions } from "#infrastructure/repository-types.ts";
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
  return event === undefined || project === undefined
    ? null
    : toEventDetail(event, project);
}
