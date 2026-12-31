import type { QueryKey } from "@tanstack/react-query";

/** Reads a cursor-paged list to its end, in order. */
export async function readEveryPage<Item, Cursor>(
  read: (
    cursor: Cursor | undefined,
  ) => Promise<{ items: Item[]; nextCursor?: Cursor | null | undefined }>,
  cursor?: Cursor,
): Promise<Item[]> {
  const page = await read(cursor);
  const next = page.nextCursor ?? undefined;
  return next === undefined
    ? page.items
    : [...page.items, ...(await readEveryPage(read, next))];
}

/** Query options that read all of a paged list into one cache entry. */
export function everyPageQuery<Item>(
  queryKey: QueryKey,
  read: (input: {
    page: { limit: number; cursor?: number };
    signal: AbortSignal;
  }) => Promise<{ items: Item[]; nextCursor?: number | null | undefined }>,
) {
  return {
    queryKey,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      readEveryPage((cursor: number | undefined) =>
        read({
          page: { limit: 100, ...(cursor === undefined ? {} : { cursor }) },
          signal,
        }),
      ),
  };
}
