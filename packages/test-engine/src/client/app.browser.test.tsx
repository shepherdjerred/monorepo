import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { afterEach, describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { z } from "zod";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";
import {
  THEMES,
  expectNoAxeViolations,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { createSeededRepository } from "@shepherdjerred/test-engine/fixtures.ts";
import type { TestEngineRepository } from "@shepherdjerred/test-engine/repository.ts";
import type { AppRouter } from "@shepherdjerred/test-engine/router.ts";
import {
  RunStatusSchema,
  RunnerKindSchema,
  WindowDaysSchema,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";

const fixedNow = new Date("2026-12-06T20:00:00.000Z");

const BatchInputSchema = z.record(z.string(), z.unknown());
const WindowInputSchema = z.object({
  windowDays: WindowDaysSchema.default(14),
});
const ListTestsInputSchema = z.object({
  windowDays: WindowDaysSchema.default(14),
  workspace: z.string().optional(),
  runner: RunnerKindSchema.optional(),
  limit: z.number().int().optional(),
});
const ListRunsInputSchema = z.object({
  workflow: z.string().optional(),
  branch: z.string().optional(),
  status: RunStatusSchema.optional(),
  limit: z.number().int().optional(),
});
const DetailInputSchema = z.object({ id: z.string() });

async function dispatchProcedure(
  repository: TestEngineRepository,
  procedure: string,
  rawInput: unknown,
): Promise<unknown> {
  switch (procedure) {
    case "overview.summary":
      return repository.getOverviewSummary(
        WindowInputSchema.parse(rawInput).windowDays,
      );
    case "flakes.list":
      return repository.listFlakyTests(ListTestsInputSchema.parse(rawInput));
    case "tests.slowest":
      return repository.listSlowestTests(ListTestsInputSchema.parse(rawInput));
    case "coverage.trends":
      return repository.getCoverageTrends(
        WindowInputSchema.parse(rawInput).windowDays,
      );
    case "coverage.byWorkspace":
      return repository.getCoverageByWorkspace(
        WindowInputSchema.parse(rawInput).windowDays,
      );
    case "runs.list":
      return repository.listRuns(ListRunsInputSchema.parse(rawInput));
    case "runs.detail":
      return repository.getRunDetail(DetailInputSchema.parse(rawInput).id);
    default:
      throw new Error(`Unhandled procedure: ${procedure}`);
  }
}

async function renderAppAt(
  initialEntry: string,
  seeded?: {
    readonly repository: TestEngineRepository;
    readonly runIds: readonly string[];
  },
) {
  const { repository, runIds } =
    seeded ?? (await createSeededRepository(fixedNow));
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const trpcClient = createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpBatchLink({
        url: "http://test-engine.local/trpc",
        fetch: async (input) => {
          const url = new URL(
            input instanceof Request
              ? input.url
              : typeof input === "string"
                ? input
                : input.toString(),
          );
          const procedures = url.pathname.replace(/^\/trpc\//u, "").split(",");
          const rawInputParam = url.searchParams.get("input");
          const parsedInputs =
            rawInputParam === null
              ? {}
              : BatchInputSchema.parse(JSON.parse(rawInputParam));
          const results = await Promise.all(
            procedures.map(async (procedure, index) => ({
              result: {
                data: await dispatchProcedure(
                  repository,
                  procedure,
                  parsedInputs[String(index)] ?? {},
                ),
              },
            })),
          );
          return Response.json(results);
        },
      }),
    ],
  });
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [initialEntry] }),
  );
  await router.load();

  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );

  return { screen, runIds, repository };
}

afterEach(async () => {
  delete document.documentElement.dataset["theme"];
  await setViewport();
});

describe.each(THEMES)("test-engine overview in %s theme", (theme) => {
  test("renders seeded summary figures and passes axe-core", async () => {
    setTheme(theme);
    const { screen } = await renderAppAt("/?window=14");

    await expect
      .element(screen.getByRole("heading", { name: "Test Engine" }))
      .toBeVisible();
    await expect.element(screen.getByText("66.7%")).toBeVisible();
    await expect.element(screen.getByText("83.9%")).toBeVisible();
    await expectNoAxeViolations();
  });
});

describe("test-engine views", () => {
  test("renders flaky tests, slowest tests, coverage, runs, and run detail", async () => {
    const flakesView = await renderAppAt("/flakes?window=14");
    await expect
      .element(flakesView.screen.getByRole("heading", { name: "Flaky Tests" }))
      .toBeVisible();
    await expect
      .element(
        flakesView.screen.getByText(
          "resolves tailscale alias with query string",
        ),
      )
      .toBeVisible();
    await flakesView.screen.unmount();

    const slowView = await renderAppAt("/slow?window=14");
    await expect
      .element(slowView.screen.getByRole("heading", { name: "Slowest Tests" }))
      .toBeVisible();
    await expect
      .element(
        slowView.screen.getByText("promotes canary release to production"),
      )
      .toBeVisible();
    await slowView.screen.unmount();

    const covView = await renderAppAt("/coverage?window=14");
    await expect
      .element(covView.screen.getByRole("heading", { name: "Coverage" }))
      .toBeVisible();
    await expect
      .element(covView.screen.getByText("packages/tasknotes-windows"))
      .toBeVisible();
    await covView.screen.unmount();

    const runsView = await renderAppAt("/runs");
    await expect
      .element(runsView.screen.getByRole("heading", { name: "Runs" }))
      .toBeVisible();
    await expect.element(runsView.screen.getByText("#412 ci")).toBeVisible();
    await runsView.screen.unmount();

    const detailId = runsView.runIds[2] ?? "";
    const detailView = await renderAppAt(`/runs/${detailId}`, {
      repository: runsView.repository,
      runIds: runsView.runIds,
    });
    await expect
      .element(
        detailView.screen.getByRole("heading", { name: /Pipeline #412/u }),
      )
      .toBeVisible();
    await expect
      .element(detailView.screen.getByText("reconciles offline edits"))
      .toBeVisible();
  });
});
