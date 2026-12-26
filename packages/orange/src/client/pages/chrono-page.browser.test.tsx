import { afterEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import type { StoryItem } from "@shepherdjerred/orange/shared/types.ts";
import {
  TRPCProvider,
  createHnQueryClient,
  createHnTrpcClient,
} from "@shepherdjerred/orange/client/lib/trpc.ts";
import { ChronoPage } from "./chrono-page.tsx";

const TOTAL_PAGES = 4;
const PAGE_SIZE = 80;
const NEWEST_SECONDS = 1_790_000_000;
const NEWEST_DAY_MS = Date.UTC(2026, 8, 21);
const DAY_MS = 86_400_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

function story(index: number): StoryItem {
  return {
    id: index + 1,
    rank: null,
    bestRank: 1,
    title: `Story ${String(index)}`,
    url: null,
    domain: null,
    by: "alice",
    score: 1,
    descendants: 0,
    time: NEWEST_SECONDS - index * 60,
    itemType: "story",
    dead: false,
    upvoted: false,
    bookmarked: false,
    favorited: false,
    hidden: false,
    visited: false,
    newCommentsCount: 0,
    filteredReason: null,
    authorNote: null,
  };
}

test("pages past the first 200 stories one day at a time", async () => {
  const cursors: (string | null)[] = [];
  vi.stubGlobal("fetch", (input: string) => {
    const raw = new URL(input).searchParams.get("input") ?? "{}";
    const cursor = /"cursor":"([^"]+)"/u.exec(raw)?.[1] ?? null;
    cursors.push(cursor);
    const page =
      cursor === null ? 0 : (NEWEST_DAY_MS - Date.parse(cursor)) / DAY_MS + 1;
    const items = Array.from({ length: PAGE_SIZE }, (_, i) =>
      story(page * PAGE_SIZE + i),
    );
    const day = new Date(NEWEST_DAY_MS - page * DAY_MS)
      .toISOString()
      .slice(0, 10);
    return Promise.resolve(
      Response.json([
        {
          result: {
            data: {
              days: [{ day, items }],
              nextBeforeDay: page + 1 < TOTAL_PAGES ? day : null,
            },
          },
        },
      ]),
    );
  });

  const queryClient = createHnQueryClient();
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <ChronoPage filter="all" viewer={undefined} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider
        trpcClient={createHnTrpcClient("http://127.0.0.1:1/trpc")}
        queryClient={queryClient}
      >
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );

  for (let page = 1; page < TOTAL_PAGES; page += 1) {
    await screen.getByRole("button", { name: "Load more days" }).click();
    await expect
      .element(
        screen.getByText(`Story ${String((page + 1) * PAGE_SIZE - 1)}`, {
          exact: true,
        }),
      )
      .toBeInTheDocument();
  }
  await expect
    .element(screen.getByRole("button", { name: "Load more days" }))
    .not.toBeInTheDocument();
  expect(new Set(cursors).size).toBe(TOTAL_PAGES);
  expect(screen.container.querySelectorAll(".hn-chrono-row")).toHaveLength(
    TOTAL_PAGES * PAGE_SIZE,
  );
});
