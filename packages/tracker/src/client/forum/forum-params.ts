import {
  ForumListSchema,
  type ForumKind,
  type ForumListInput,
  type ForumSort,
} from "#shared/forum.ts";
import { forumSearch, type ForumSearch } from "#client/routes/search.ts";

export type ForumStateFilter = ForumListInput["state"];

export type ForumFilters = {
  query: string;
  kind: ForumKind | "";
  state: ForumStateFilter;
  explicitState: boolean;
  project: string;
  scope: string;
  sort: ForumSort | "";
  inbox: boolean;
  unread: boolean;
};

export const noProjectFilterValue = "__none__";

export function readForumFilters(search: ForumSearch): ForumFilters {
  const query = search.q ?? "";
  const parsedState = ForumListSchema.shape.state.safeParse(search.state);
  const explicitState = search.state !== undefined && parsedState.success;
  const state: ForumStateFilter = explicitState
    ? parsedState.data
    : query.trim() === ""
      ? "active"
      : "all";
  return {
    query,
    kind: search.kind ?? "",
    state,
    explicitState,
    project: search.project ?? "",
    scope: search.scope ?? "",
    sort: search.sort ?? "",
    inbox: search.inbox === "1",
    unread: search.unread === "1",
  };
}

/** Filter changes as search keys: an empty or null value removes its key. */
export function forumChanges(
  changes: Record<string, string | null | undefined>,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(changes).map(([key, value]) => [
      key,
      value === null || value === "" ? undefined : value,
    ]),
  );
}

export function hasActiveForumFilters(filters: ForumFilters): boolean {
  return (
    filters.query.trim() !== "" ||
    filters.kind !== "" ||
    filters.explicitState ||
    filters.project !== "" ||
    filters.scope.trim() !== "" ||
    filters.sort !== "" ||
    filters.inbox ||
    filters.unread
  );
}

export function toForumListInput(
  filters: ForumFilters,
  viewerActorKey: string,
): {
  kind?: ForumKind;
  scopes: string[];
  state: ForumStateFilter;
  projectSlug?: string | null;
  unreadOnly: boolean;
  subscribedOnly: boolean;
  viewerActorKey: string;
  sort?: ForumSort;
  query?: string;
  limit: number;
} {
  const trimmedScope = filters.scope.trim();
  const trimmedQuery = filters.query.trim();
  return {
    ...(filters.kind === "" ? {} : { kind: filters.kind }),
    scopes: trimmedScope === "" ? [] : [trimmedScope],
    state: filters.state,
    ...(filters.project === ""
      ? {}
      : {
          projectSlug:
            filters.project === noProjectFilterValue ? null : filters.project,
        }),
    unreadOnly: filters.unread,
    subscribedOnly: filters.inbox,
    viewerActorKey,
    ...(filters.sort === "" ? {} : { sort: filters.sort }),
    ...(trimmedQuery === "" ? {} : { query: trimmedQuery }),
    limit: 50,
  };
}

/**
 * "Clear filters": every forum key removed, the rest of the address (the
 * team in view) kept.
 */
export function clearedForumSearch(): Record<string, undefined> {
  return Object.fromEntries(
    Object.keys(forumSearch({})).map((key) => [key, undefined]),
  );
}
