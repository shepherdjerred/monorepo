import { createTestQueryClient } from "@shepherdjerred/console-client/testing";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";

import { TrackerHomeCard } from "#modules/tracker/client.tsx";
import {
  createHubMountHarness,
  installHubJsdomGlobals,
} from "./test-mount.tsx";

installHubJsdomGlobals();

const { mount, cleanup } = createHubMountHarness();

/** One team's triage queue, holding fewer issues than its total. */
function triageQueue(teamKey: string, total: number, shown: number) {
  return {
    teamKey,
    total,
    items: Array.from({ length: shown }, (_, index) => ({
      identifier: `${teamKey}-${String(index + 1)}`,
      title: `${teamKey} issue`,
      labels: [],
    })),
  };
}

function mockHubTrpcProcedure(
  procedure: string,
  input: unknown,
):
  | { readonly ok: true; readonly data: unknown }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
    }
  | null {
  if (procedure === "investigate.metrics") {
    return {
      ok: true,
      data: {
        query: "sum(rate(http_requests_total[5m]))",
        fromMs: 1_765_840_000_000,
        toMs: 1_765_861_600_000,
        stepSeconds: 60,
        series: [
          {
            name: "scout-for-lol",
            points: [
              [1_765_840_000, 1.2],
              [1_765_850_800, 2.8],
              [1_765_861_600, 1.9],
            ],
          },
        ],
        grafanaExploreUrl:
          "https://grafana.tailnet-1a49.ts.net/explore?panes=%7B%22a%22%3A%7B%22range%22%3A%7B%22from%22%3A%221765840000000%22%2C%22to%22%3A%221765861600000%22%7D%7D%7D",
      },
    };
  }
  if (procedure === "investigate.logs") {
    return {
      ok: true,
      data: {
        query: '{namespace="scout"}',
        fromMs: 1_765_840_000_000,
        toMs: 1_765_861_600_000,
        entries: [
          {
            id: "log-1",
            timestampMs: 1_765_861_500_000,
            severity: "error",
            service: "scout-for-lol",
            message: "upstream timeout talking to Riot API",
            labels: { namespace: "scout" },
          },
        ],
        grafanaExploreUrl:
          "https://grafana.tailnet-1a49.ts.net/explore?panes=%7B%22a%22%3A%7B%22datasource%22%3A%22loki%22%7D%7D",
      },
    };
  }
  if (procedure === "investigate.traces") {
    return {
      ok: true,
      data: {
        query: "{ }",
        fromMs: 1_765_840_000_000,
        toMs: 1_765_861_600_000,
        truncated: false,
        traces: [
          {
            traceId: "abc123def4560000abc123def4560000",
            rootServiceName: "scout-for-lol",
            rootTraceName: "GET /api/matches",
            startedAtMs: 1_765_861_400_000,
            durationMs: 184,
            spanCount: 2,
            errorCount: 0,
          },
        ],
        grafanaExploreUrl:
          "https://grafana.tailnet-1a49.ts.net/explore?panes=%7B%22a%22%3A%7B%22datasource%22%3A%22tempo%22%7D%7D",
      },
    };
  }
  if (procedure === "search.railStatus") {
    return {
      ok: true,
      data: {
        generatedAt: "2026-12-16T06:00:00.000Z",
        consoles: {
          hub: { tone: "error", count: 1, label: "1 firing alert" },
          tracker: { tone: "warning", count: 2, label: "2 triage issues" },
          delivery: { tone: "ok", count: 0 },
        },
        hiddenConsoles: ["agents"],
      },
    };
  }
  if (procedure === "search.query") {
    return {
      ok: true,
      data: {
        results: [
          {
            id: "tracker:AI-1698",
            category: "Tracker",
            label: "AI-1698 · Fix event-exporter Loki port",
            detail: "P1 · Triage",
            href: "https://tracker.tailnet-1a49.ts.net/issues/AI-1698",
            icon: "list-todo",
          },
          {
            id: "service:scout-for-lol",
            category: "Services",
            label: "Scout for LoL",
            detail: "scout-for-lol · ok",
            href: "https://hub.tailnet-1a49.ts.net/services/scout-for-lol",
            icon: "house",
          },
        ],
        degradedSources: [],
      },
    };
  }
  if (
    procedure === "ops.serviceDetail" &&
    typeof input === "object" &&
    input !== null &&
    "id" in input &&
    input.id === "delivery"
  ) {
    const delivery = new ServiceIndex().byId("delivery");
    if (delivery === undefined) {
      throw new Error("Expected delivery in ServiceIndex");
    }
    return {
      ok: true,
      data: {
        service: delivery,
        snapshotGeneratedAt: "2026-12-16T06:00:00.000Z",
        signals: [],
        changes: [],
        links: [],
      },
    };
  }
  if (procedure === "ops.facet") {
    return {
      ok: false,
      status: 404,
      code: "NOT_FOUND",
      message: "Unavailable in test",
    };
  }
  if (procedure === "ops.facets") {
    return {
      ok: true,
      data: { generatedAt: null, receivedAt: null, stale: false, facets: {} },
    };
  }
  if (procedure === "alerts.list") {
    return { ok: true, data: { items: [], nextCursor: null } };
  }
  if (procedure === "reports.feed") {
    return { ok: true, data: { items: [] } };
  }
  return null;
}

function mockHubTrpcRequest(rawUrl: string): Response | null {
  const parsed = new URL(rawUrl, "http://localhost");
  if (!parsed.pathname.startsWith("/trpc/")) return null;
  const procedures = parsed.pathname.slice("/trpc/".length).split(",");
  const isBatch = parsed.searchParams.get("batch") === "1";
  const rawInput = parsed.searchParams.get("input");
  const parsedInput: unknown =
    rawInput === null ? undefined : JSON.parse(rawInput);
  const batchInputs = isBatch
    ? z.record(z.string(), z.unknown()).safeParse(parsedInput).data
    : undefined;

  const results = procedures.map((proc, index) => {
    const procInput =
      batchInputs === undefined ? parsedInput : batchInputs[String(index)];
    return mockHubTrpcProcedure(proc, procInput);
  });
  if (results.some((entry) => entry === null)) return null;

  const entries = results.map((entry) => {
    if (entry === null) throw new Error("unreachable");
    if (entry.ok) return { result: { data: entry.data } };
    return {
      error: {
        message: entry.message,
        code: -32_004,
        data: { code: entry.code, httpStatus: entry.status },
      },
    };
  });
  return Response.json(isBatch ? entries : entries[0]);
}

function installMockHubApi(): ReturnType<typeof vi.spyOn> {
  const realFetch = globalThis.fetch.bind(globalThis);
  return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const mocked = mockHubTrpcRequest(url);
    if (mocked !== null) return Promise.resolve(mocked);
    return realFetch(input, init);
  });
}

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  delete document.documentElement.dataset["theme"];
  await setViewport();
});

describe.each(THEMES)("Hub Power-Up surfaces in the %s theme", (theme) => {
  it("renders /investigate inside Option A ConsoleShell with 0 axe violations and 0 overflow on desktop", async () => {
    installMockHubApi();
    setTheme(theme);
    await setViewport(VIEWPORTS.desktop);
    const { container } = await mount("/investigate");

    await vi.waitFor(() => {
      expect(container.querySelector("#main-heading")?.textContent).toBe(
        "Investigate",
      );
      expect(
        container.querySelector('nav[aria-label="Platform consoles"]'),
      ).not.toBeNull();
    }, 10_000);

    await vi.waitFor(() => {
      const grafanaLink = container.querySelector<HTMLAnchorElement>(
        'a[href*="grafana.tailnet-1a49.ts.net/explore"]',
      );
      expect(grafanaLink).not.toBeNull();
    }, 10_000);

    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  }, 20_000);

  it("renders /investigate cleanly on mobile with 0 axe violations and 0 overflow", async () => {
    installMockHubApi();
    setTheme(theme);
    await setViewport(VIEWPORTS.mobile);
    const { container } = await mount("/investigate");

    await vi.waitFor(() => {
      expect(container.querySelector("#main-heading")?.textContent).toBe(
        "Investigate",
      );
      expect(
        container.querySelector('button[aria-label="Open navigation"]'),
      ).not.toBeNull();
    }, 10_000);

    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  }, 20_000);
});

describe("Hub Power-Up interactive workflows", () => {
  it("leaves the consoles Hub hides out of the switcher and still opens /agents", async () => {
    installMockHubApi();
    await setViewport(VIEWPORTS.desktop);
    const { container } = await mount("/agents");
    await vi.waitFor(() => {
      expect(
        container.querySelector('button[aria-label="All 14 consoles"]'),
      ).not.toBeNull();
      expect(container.querySelector("h1")?.textContent).toBe("Agents");
    }, 10_000);
  }, 20_000);

  it("renders standardized 4 tabs and cross-origin console link on /services/delivery", async () => {
    installMockHubApi();
    await setViewport(VIEWPORTS.desktop);
    const { container } = await mount("/services/delivery");

    await vi.waitFor(() => {
      const tabs = [
        ...container.querySelectorAll(
          '[aria-label="Service sections"] .ui-tab',
        ),
      ].map((el) => (el.textContent ?? "").replace(/\d+$/u, "").trim());
      expect(tabs).toEqual([
        "Overview",
        "Releases & Config",
        "Investigate",
        "Errors & Issues",
      ]);
    }, 10_000);

    const consoleLink = container.querySelector<HTMLAnchorElement>(
      'a[href*="from=hub"]',
    );
    expect(consoleLink).not.toBeNull();
    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  }, 20_000);

  it("runs federated search through the Option A ⌘K command palette", async () => {
    installMockHubApi();
    await setViewport(VIEWPORTS.desktop);
    const { container } = await mount("/investigate");

    await vi.waitFor(() => {
      expect(container.querySelector("#main-heading")?.textContent).toBe(
        "Investigate",
      );
    }, 10_000);

    const searchButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Search and commands"]',
    );
    expect(searchButton).not.toBeNull();
    searchButton?.click();

    await vi.waitFor(() => {
      expect(
        document.querySelector<HTMLInputElement>('input[role="combobox"]'),
      ).not.toBeNull();
    }, 10_000);

    const input = document.querySelector<HTMLInputElement>(
      'input[role="combobox"]',
    );
    if (input !== null) {
      await userEvent.fill(input, "AI-1698");
    }

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "AI-1698 · Fix event-exporter Loki port",
      );
    }, 10_000);
  }, 20_000);

  it("deduplicates repeated agent actors in TrackerHomeCard assignee dropdowns", async () => {
    await setViewport(VIEWPORTS.desktop);
    const realFetch = globalThis.fetch.bind(globalThis);
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.includes("/api/tracker/trpc/meta.bootstrap")) {
        return Promise.resolve(
          Response.json({
            result: {
              data: {
                teams: [{ id: "t-ai", key: "AI", name: "AI" }],
                states: [
                  { id: "st-triage", name: "Triage", type: "triage" },
                  { id: "st-backlog", name: "Backlog", type: "backlog" },
                ],
                labels: [],
                projects: [],
                actors: [
                  {
                    key: "antigravity:sess-1",
                    name: "antigravity",
                    kind: "agent",
                    lastSeenAt: "2026-12-10T00:00:00Z",
                  },
                  {
                    key: "antigravity:sess-2",
                    name: "antigravity",
                    kind: "agent",
                    lastSeenAt: "2026-12-16T18:00:00Z",
                  },
                  {
                    key: "antigravity:sess-3",
                    name: "antigravity",
                    kind: "agent",
                    lastSeenAt: "2026-12-12T00:00:00Z",
                  },
                  {
                    key: "codex:sess-a",
                    name: "codex",
                    kind: "agent",
                    lastSeenAt: "2026-12-16T12:00:00Z",
                  },
                  {
                    key: "codex:sess-b",
                    name: "codex",
                    kind: "agent",
                    lastSeenAt: "2026-12-14T12:00:00Z",
                  },
                  {
                    key: "human:jerred",
                    name: "Jerred Shepherd",
                    kind: "human",
                  },
                ],
              },
            },
          }),
        );
      }
      if (url.includes("/api/tracker/trpc/issues.triageQueue")) {
        return Promise.resolve(
          Response.json({
            result: {
              data: [
                {
                  teamKey: "AI",
                  total: 1,
                  items: [
                    {
                      identifier: "AI-1701",
                      title: "Deduplicate assignee select options",
                      revision: 2,
                      priority: 2,
                      state: { name: "Triage", type: "triage" },
                      assignee: {
                        key: "antigravity:sess-1",
                        name: "antigravity",
                        kind: "agent",
                      },
                      labels: [],
                    },
                  ],
                },
              ],
            },
          }),
        );
      }
      return realFetch(input, init);
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = createTestQueryClient();
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <TrackerHomeCard />
        </QueryClientProvider>,
      );
    });

    try {
      await vi.waitFor(() => {
        const select = container.querySelector<HTMLSelectElement>(
          'select[aria-label="Assignee for AI-1701"]',
        );
        expect(select).not.toBeNull();
        const labels = [...(select?.options ?? [])].map(
          (option) => option.textContent ?? "",
        );
        expect(labels).toEqual([
          "Unassigned",
          "Jerred Shepherd",
          "antigravity",
          "codex",
        ]);
        expect(select?.value).toBe("antigravity:sess-1");
      }, 10_000);
      await expectNoAxeViolations();
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  }, 20_000);
});

describe("Tracker triage card", () => {
  let root: Root | undefined;
  const container = document.createElement("div");
  const queryClient = createTestQueryClient();
  let trackerIsUp = true;

  async function renderCard(): Promise<void> {
    await setViewport(VIEWPORTS.desktop);
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = input instanceof Request ? input.url : String(input);
      return Promise.resolve(
        trackerIsUp && url.includes("issues.triageQueue")
          ? Response.json({
              result: {
                data: [triageQueue("SJ", 3, 3), triageQueue("AI", 41, 20)],
              },
            })
          : Response.json({ error: { message: "down" } }, { status: 503 }),
      );
    });
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <QueryClientProvider client={queryClient}>
          <TrackerHomeCard />
        </QueryClientProvider>,
      );
    });
  }

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container.remove();
    queryClient.clear();
    trackerIsUp = true;
  });

  const tabs = () => [
    ...container.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ];
  const tabTexts = () => tabs().map((tab) => tab.textContent);
  const rows = () => container.querySelectorAll(".trk-row").length;

  it("counts every issue in triage for each team, whichever tab is open", async () => {
    await renderCard();
    await vi.waitFor(() => {
      expect(tabTexts()).toEqual(["All44", "SJ3", "AI41"]);
    }, 10_000);
    expect(rows()).toBe(20);
    expect(container.textContent).toContain(
      "Showing 20 of 44 issues in triage.",
    );

    await userEvent.click(tabs()[1] ?? container);
    await vi.waitFor(() => {
      expect(rows()).toBe(3);
    }, 10_000);
    expect(tabs()[0]?.textContent).toBe("All44");
    expect(container.textContent).not.toContain("Showing");
  }, 20_000);

  it("drops the counts with the rows when a later refresh fails", async () => {
    await renderCard();
    await vi.waitFor(() => {
      expect(tabTexts()).toEqual(["All44", "SJ3", "AI41"]);
    }, 10_000);

    trackerIsUp = false;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["tracker-triage"] });
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "Tracker live actions unavailable",
      );
    }, 10_000);
    expect(tabTexts()).toEqual(["All", "SJ", "AI"]);
    expect(container.textContent).not.toContain("Showing");
  }, 20_000);

  it("shows no counts when the first load fails", async () => {
    trackerIsUp = false;
    await renderCard();
    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "Tracker live actions unavailable",
      );
    }, 10_000);
    expect(tabTexts()).toEqual(["All", "SJ", "AI"]);
    expect(container.textContent).not.toContain("Showing");
  }, 20_000);
});
