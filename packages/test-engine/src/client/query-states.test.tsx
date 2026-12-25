import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createConsoleTRPCClient } from "@shepherdjerred/console-client";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createRichSeededRepository } from "@shepherdjerred/test-engine/fixtures-rich.ts";
import type { AppRouter } from "@shepherdjerred/test-engine/router.ts";
import { createApp } from "@shepherdjerred/test-engine/server.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";

const fixedNow = new Date("2026-12-06T20:00:00.000Z");

/** Every page that shows figures or counts, with one figure it must not fake. */
const PAGES = [
  { entry: "/?window=14", panel: "readiness matrix" },
  { entry: "/workspaces?window=14", panel: "workspace health" },
  { entry: "/flakes?window=14", panel: "flaky tests" },
  { entry: "/slow?window=14", panel: "slowest tests" },
  { entry: "/evals?window=14", panel: "eval suites" },
  { entry: "/coverage?window=14&scope=compare", panel: "comparison" },
  { entry: "/coverage?window=14&scope=unit", panel: "workspace coverage" },
  { entry: "/runs", panel: "runs" },
];

/** One page over the real API, whose database can be switched off. */
async function openPage(entry: string) {
  const { repository } = await createRichSeededRepository(fixedNow);
  const app = createApp({
    repository,
    ready: () => Promise.resolve(true),
    ingestToken: undefined,
  });
  let failing = false;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    failing
      ? Promise.resolve(
          Response.json(
            {
              error: {
                message: "database gone",
                code: -32_603,
                data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
              },
            },
            { status: 500 },
          ),
        )
      : app.request(url, init),
  );

  // Rendering never fetches here, so each state is set by `load` alone.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        retryOnMount: false,
        refetchOnMount: false,
        staleTime: Infinity,
      },
    },
  });
  const trpcClient = createConsoleTRPCClient<AppRouter>({
    url: "http://localhost/trpc",
    batch: false,
  });
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [entry] }),
  );
  await router.load();
  const html = () =>
    renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          <RouterProvider router={router} />
        </TRPCProvider>
      </QueryClientProvider>,
    );
  html();
  return {
    html,
    load: async (options: { readonly failing: boolean }) => {
      ({ failing } = options);
      await Promise.allSettled(
        queryClient
          .getQueryCache()
          .getAll()
          .map((query) => query.fetch()),
      );
    },
  };
}

/** The label, value, hint and colour of each summary figure on a page. */
function figuresIn(html: string) {
  const strips = html.match(/<dl[^>]*ui-strip.*?<\/dl>/gsu) ?? [];
  return strips.join("");
}

function rowCount(html: string): number {
  return html.match(/<tr/gu)?.length ?? 0;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(PAGES)("$entry", ({ entry, panel }) => {
  test("shows no figures while loading", async () => {
    const page = await openPage(entry);
    const html = page.html();
    expect(html).toContain("Loading");
    expect(figuresIn(html)).not.toMatch(/data-sev="(?:ok|warning)"/u);
    expect(figuresIn(html)).not.toMatch(/>\d/u);
    expect(html).not.toMatch(/\b0 (?:workspaces|suites|runs)\b/u);
  });

  test("says what failed instead of showing zeros", async () => {
    const page = await openPage(entry);
    await page.load({ failing: true });
    const html = page.html();
    expect(html).toContain(`Failed to load ${panel}: database gone`);
    expect(html).not.toContain("Loading");
    expect(html).not.toContain("Showing the last loaded results.");
    expect(figuresIn(html)).not.toMatch(/data-sev="(?:ok|warning)"/u);
    expect(figuresIn(html)).not.toMatch(/>\d/u);
  });

  test("keeps the last results after a failed refresh and says so", async () => {
    const page = await openPage(entry);
    await page.load({ failing: false });
    const loaded = page.html();
    expect(loaded).not.toContain("Failed to load");
    expect(loaded).not.toContain("Refresh failed");

    await page.load({ failing: true });
    const html = page.html();
    expect(html).toContain(
      `Failed to load ${panel}: database gone. Showing the last loaded results.`,
    );
    expect(rowCount(html)).toBe(rowCount(loaded));
    if (figuresIn(loaded) !== "") {
      expect(figuresIn(html)).toContain("Refresh failed");
    }
  });
});

test("Overview keeps the flaky count when only its refresh fails", async () => {
  const page = await openPage("/?window=14");
  expect(page.html()).not.toContain("Refresh failed");
  await page.load({ failing: false });
  const count = /Flaky tests.*?(\d+)/su.exec(figuresIn(page.html()))?.[1];
  await page.load({ failing: true });
  expect(figuresIn(page.html())).toMatch(
    new RegExp(`Flaky tests.*?${String(count)}.*?Refresh failed`, "su"),
  );
});
