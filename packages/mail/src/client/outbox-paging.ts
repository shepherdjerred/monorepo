import type { OutboxSearch } from "./format.ts";

/** Messages per outbox page. */
export const OUTBOX_PAGE_SIZE = 50;

/** Where one page of the outbox sits in the whole list. */
export type OutboxPageInfo = {
  /** 1-based positions of the first and last message; absent on an empty page. */
  readonly range?: { readonly first: number; readonly last: number };
  /** Offset of the next older page; absent on the last page. */
  readonly older?: number;
  /** Offset of the last page, set only when this page starts past the end. */
  readonly lastPage?: number;
};

export function outboxPageInfo(
  offset: number,
  shown: number,
  total: number,
): OutboxPageInfo {
  if (shown === 0) {
    return total === 0 || offset < total
      ? {}
      : {
          lastPage:
            Math.floor((total - 1) / OUTBOX_PAGE_SIZE) * OUTBOX_PAGE_SIZE,
        };
  }
  const last = offset + shown;
  return {
    range: { first: offset + 1, last },
    ...(last < total ? { older: last } : {}),
  };
}

/** "51–100 of 134 messages", or just the total when it all fits on one page. */
export function outboxCountLabel(
  offset: number,
  shown: number,
  total: number,
): string {
  const { range } = outboxPageInfo(offset, shown, total);
  const count = `${String(total)} message${total === 1 ? "" : "s"}`;
  return range === undefined || shown === total
    ? count
    : `${String(range.first)}–${String(range.last)} of ${count}`;
}

/** The outbox at `offset`, with the current filters; the first page has none. */
export function outboxPageHref(search: OutboxSearch, offset: number): string {
  const params = new URLSearchParams();
  if (search.status !== undefined) params.set("status", search.status);
  if (search.client !== undefined) params.set("client", search.client);
  if (search.q !== undefined) params.set("q", search.q);
  if (offset > 0) params.set("offset", String(offset));
  const query = params.toString();
  return query.length === 0 ? "/" : `/?${query}`;
}

/** Whether two outbox searches differ only in their page. */
export function outboxPageChanged(
  previous: OutboxSearch,
  next: OutboxSearch,
): boolean {
  return (
    previous.offset !== next.offset &&
    outboxPageHref(previous, 0) === outboxPageHref(next, 0)
  );
}
