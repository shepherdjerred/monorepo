import { createRoute, redirect } from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";

function readStringParam(
  search: Record<string, unknown>,
  key: string,
): string | null {
  const val = search[key];
  if (typeof val === "string" && val.trim().length > 0) return val.trim();
  if (typeof val === "number" && Number.isFinite(val)) return String(val);
  return null;
}

function readPositiveIntParam(
  search: Record<string, unknown>,
  key: string,
): number | null {
  const parsed = Number(search[key]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function userTabAlias<TParent extends AnyRoute>(
  parentRoute: TParent,
  path: string,
  tab: "threads" | "submissions" | "upvoted" | undefined,
) {
  return createRoute({
    getParentRoute: () => parentRoute,
    path,
    beforeLoad: ({ location }) => {
      const id = readStringParam(location.search, "id");
      if (id !== null) {
        redirect({
          to: "/user/$username",
          params: { username: id },
          search: { tab, page: 1 },
          throw: true,
        });
      }
      redirect({ to: "/", throw: true });
    },
  });
}

function itemQueryAliasRoute<TParent extends AnyRoute>(
  parentRoute: TParent,
  path: string,
  sort: "latest" | undefined,
) {
  return createRoute({
    getParentRoute: () => parentRoute,
    path,
    beforeLoad: ({ location }) => {
      const id = readPositiveIntParam(location.search, "id");
      if (id !== null) {
        redirect({
          to: "/item/$id",
          params: { id: String(id) },
          search: sort === undefined ? {} : { sort },
          throw: true,
        });
      }
      redirect({ to: "/", throw: true });
    },
  });
}

/**
 * Classic Hacker News URL aliases so links copied from news.ycombinator.com
 * open the corresponding Orange view instead of hitting 404.
 */
export function createHnAliasRoutes<TParent extends AnyRoute>(
  parentRoute: TParent,
) {
  return [
    createRoute({
      getParentRoute: () => parentRoute,
      path: "/news",
      beforeLoad: () => {
        redirect({ to: "/", throw: true });
      },
    }),
    createRoute({
      getParentRoute: () => parentRoute,
      path: "/newest",
      beforeLoad: () => {
        redirect({ to: "/new", search: { page: 1 }, throw: true });
      },
    }),
    createRoute({
      getParentRoute: () => parentRoute,
      path: "/newcomments",
      beforeLoad: () => {
        redirect({ to: "/comments", search: { page: 1 }, throw: true });
      },
    }),
    itemQueryAliasRoute(parentRoute, "/item", undefined),
    itemQueryAliasRoute(parentRoute, "/latest", "latest"),
    userTabAlias(parentRoute, "/user", undefined),
    userTabAlias(parentRoute, "/threads", "threads"),
    userTabAlias(parentRoute, "/submitted", "submissions"),
    userTabAlias(parentRoute, "/upvoted", "upvoted"),
    createRoute({
      getParentRoute: () => parentRoute,
      path: "/favorites",
      beforeLoad: () => {
        redirect({
          to: "/saved",
          search: { kind: "HN_FAVORITE" },
          throw: true,
        });
      },
    }),
    createRoute({
      getParentRoute: () => parentRoute,
      path: "/from",
      beforeLoad: ({ location }) => {
        const site = readStringParam(location.search, "site") ?? "";
        redirect({
          to: "/search",
          search: {
            q: site,
            type: "story",
            sort: "date",
            range: "all",
            page: 0,
          },
          throw: true,
        });
      },
    }),
    createRoute({
      getParentRoute: () => parentRoute,
      path: "/over",
      beforeLoad: ({ location }) => {
        const points = readPositiveIntParam(location.search, "points") ?? 100;
        redirect({
          to: "/search",
          search: {
            q: "",
            type: "story",
            sort: "date",
            range: "week",
            minPoints: points,
            page: 0,
          },
          throw: true,
        });
      },
    }),
  ] as const;
}
