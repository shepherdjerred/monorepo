import type { z } from "zod";
import {
  WatchedCatalogQuerySchema,
  type WatchedCatalogItem,
} from "#shared/watch-history/contract.ts";

export type WatchedKindFilter = z.infer<
  typeof WatchedCatalogQuerySchema.shape.kind
>;
export type WatchedDiskFilter = z.infer<
  typeof WatchedCatalogQuerySchema.shape.onDisk
>;
export type WatchedSort = z.infer<typeof WatchedCatalogQuerySchema.shape.sort>;

export type WatchedView = {
  q: string;
  kind: WatchedKindFilter;
  onDisk: WatchedDiskFilter;
  sort: WatchedSort;
};

export const WATCHED_DEFAULT: WatchedView = {
  q: "",
  kind: "all",
  onDisk: "all",
  sort: "recent",
};

export const WATCHED_PAGE_SIZE = 48;
export const WATCHED_SEARCH_LIMIT = 200;

export function readWatchedView(params: URLSearchParams): WatchedView {
  const kind = WatchedCatalogQuerySchema.shape.kind.safeParse(
    params.get("kind"),
  );
  const onDisk = WatchedCatalogQuerySchema.shape.onDisk.safeParse(
    params.get("onDisk"),
  );
  const sort = WatchedCatalogQuerySchema.shape.sort.safeParse(
    params.get("sort"),
  );
  return {
    q: (params.get("q") ?? "").slice(0, WATCHED_SEARCH_LIMIT),
    kind: kind.success ? kind.data : "all",
    onDisk: onDisk.success ? onDisk.data : "all",
    sort: sort.success ? sort.data : "recent",
  };
}

export function watchedParams(view: WatchedView): URLSearchParams {
  const params = new URLSearchParams();
  if (view.q.trim() !== "") params.set("q", view.q.trim());
  if (view.kind !== "all") params.set("kind", view.kind);
  if (view.onDisk !== "all") params.set("onDisk", view.onDisk);
  if (view.sort !== "recent") params.set("sort", view.sort);
  return params;
}

export function watchedSearch(view: WatchedView): string {
  const query = watchedParams(view).toString();
  return query === "" ? "" : `?${query}`;
}

export function isWatchedFiltered(view: WatchedView): boolean {
  return (
    view.q.trim() !== "" ||
    view.kind !== "all" ||
    view.onDisk !== "all" ||
    view.sort !== "recent"
  );
}

export function watchedApiPath(view: WatchedView, offset: number): string {
  const params = watchedParams(view);
  params.set("limit", String(WATCHED_PAGE_SIZE));
  if (offset > 0) params.set("offset", String(offset));
  return `/watched?${params.toString()}`;
}

export function watchedItemHref(item: WatchedCatalogItem): string {
  return item.onDisk && item.mediaId !== null
    ? `/media/${encodeURIComponent(item.mediaId)}`
    : `/catalog/${item.kind}/${String(item.tmdbId)}`;
}

export function watchedItemNote(
  item: WatchedCatalogItem,
  locale?: string,
): string {
  const parts: string[] = [];
  if (item.kind === "series" && item.episodesWatched > 0) {
    parts.push(
      `${String(item.episodesWatched)} ${item.episodesWatched === 1 ? "ep" : "eps"}`,
    );
  } else if (item.watchCount > 1) {
    parts.push(`${String(item.watchCount)}×`);
  }
  const date = new Date(item.lastWatchedAt);
  if (!Number.isNaN(date.getTime())) {
    const label = new Intl.DateTimeFormat(locale, {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
    parts.push(label);
  }
  return parts.join(" · ");
}
