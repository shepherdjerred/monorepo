import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";

import type { FleetOverview } from "@shepherdjerred/browser/fleet-contract";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import {
  createHubMountHarness,
  installHubJsdomGlobals,
} from "#client/test-mount.tsx";

import {
  browserFleetOverviewQuery,
  browserReportQuery,
  browserReportsQuery,
} from "./api.ts";
import {
  browsersClientModule,
  createBrowsersPaletteSearch,
} from "./client.tsx";
import {
  FIXTURE_REPORT_SUMMARIES,
  fixtureReportDetail,
} from "./fixture-reports.ts";
import { filterFleet } from "./fleet-hosts-section.tsx";

installHubJsdomGlobals();

const NOW_ISO = "2026-12-22T20:00:00.000Z";

const SAMPLE_OVERVIEW: FleetOverview = {
  generatedAt: NOW_ISO,
  hosts: [
    {
      host: "browser-cluster",
      kind: "cluster",
      platform: "linux",
      online: true,
      stale: false,
      chromiumVersion: "158.0.8127.107",
      sharedPoolRunning: true,
      extensions: [
        {
          id: "ublock-origin-lite",
          version: "2026.1204.2038",
          installed: true,
          path: "/opt/browser-extensions/ublock-origin-lite",
        },
        {
          id: "anticaptcha",
          version: "0.83",
          installed: true,
          path: "/opt/browser-extensions/anticaptcha",
        },
      ],
      sessions: [
        {
          id: "sess-cluster-1",
          scope: "streambot",
          agentId: "claude-code:sess-hub-01",
          worktree: null,
          engine: "chromium",
          mode: "ephemeral-pool",
          profileName: null,
          headed: false,
          extensionsLoaded: [],
          tabIds: ["tab-cluster-1"],
          createdAt: NOW_ISO,
          lastActiveAt: NOW_ISO,
          expiresAt: "2026-12-22T20:30:00.000Z",
        },
      ],
      profiles: [
        {
          name: "default",
          path: "/data/profiles/default",
          running: true,
          headed: false,
          sessionId: "sess-default-profile",
          extensionsLoaded: ["ublock-origin-lite", "anticaptcha"],
          tabCount: 1,
          lastActiveAt: NOW_ISO,
        },
      ],
      tabs: [
        {
          id: "tab-cluster-1",
          sessionId: "sess-cluster-1",
          profileName: null,
          url: "https://example.com/live",
          title: "Example Live",
          activeFrameUrl: null,
          createdAt: NOW_ISO,
          lastActiveAt: NOW_ISO,
        },
      ],
      lastSeenAt: NOW_ISO,
    },
    {
      host: "macbook",
      kind: "workstation",
      platform: "darwin",
      online: true,
      stale: false,
      chromiumVersion: "158.0.8127.107",
      sharedPoolRunning: true,
      extensions: [],
      sessions: [],
      profiles: [],
      tabs: [],
      lastSeenAt: NOW_ISO,
    },
  ],
  recentEvents: [
    {
      id: "evt-1",
      timestamp: NOW_ISO,
      kind: "idpi_warning",
      host: "browser-cluster",
      sessionId: "sess-cluster-1",
      profileName: null,
      agentId: "claude-code:sess-hub-01",
      url: "https://example.com/live",
      detail: "Flagged untrusted instruction pattern",
    },
  ],
};

const { mount: mountHub, cleanup } = createHubMountHarness();

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  delete document.documentElement.dataset["theme"];
  await setViewport();
});

describe("Hub Browsers client module", () => {
  it("declares nav entry, command palette actions, and fleet palette search", async () => {
    expect(browsersClientModule.id).toBe("browsers");
    expect(browsersClientModule.basePath).toBe("/browsers");
    expect(browsersClientModule.nav.map((item) => item.label)).toEqual([
      "Browsers",
    ]);

    const search = createBrowsersPaletteSearch(() =>
      Promise.resolve(SAMPLE_OVERVIEW),
    );
    const controller = new AbortController();
    const results = await search("streambot", controller.signal);
    expect(results).toEqual([
      {
        id: "browser-session-sess-cluster-1",
        group: "Browsers",
        label: "claude-code:sess-hub-01",
        detail: "browser-cluster · streambot",
        to: "/browsers?q=sess-cluster-1&tab=sessions",
      },
    ]);
  });

  it("keeps an agent's tabs when filtering by its agent key", () => {
    const filtered = filterFleet(
      SAMPLE_OVERVIEW,
      undefined,
      "claude-code:sess-hub-01",
    );
    expect(filtered.sessions.map((s) => s.id)).toEqual(["sess-cluster-1"]);
    expect(filtered.tabs.map((t) => t.id)).toEqual(["tab-cluster-1"]);
    expect(
      filterFleet(SAMPLE_OVERVIEW, undefined, "Example ").tabs,
    ).toHaveLength(1);
    expect(filterFleet(SAMPLE_OVERVIEW, undefined, "codex:other").tabs).toEqual(
      [],
    );
  });

  it.each(THEMES)(
    "renders /browsers cleanly on desktop in %s theme with 0 axe violations and 0 overflow",
    async (theme) => {
      setTheme(theme);
      await setViewport(VIEWPORTS.desktop);
      const { container } = await mountHub("/browsers", (queryClient) => {
        queryClient.setQueryData(
          browserFleetOverviewQuery().queryKey,
          SAMPLE_OVERVIEW,
        );
        queryClient.setQueryData(browserReportsQuery().queryKey, []);
      });

      await vi.waitFor(() => {
        expect(container.textContent).toContain("browser-cluster");
        expect(container.textContent).toContain("sess-cluster-1");
        expect(container.textContent).toContain(
          "ublock-origin-lite@2026.1204.2038",
        );
      }, 10_000);

      expect(container.textContent).toContain("2 / 2");
      expect(container.textContent).toContain("Example Live");
      expect(container.textContent).toContain(
        "Flagged untrusted instruction pattern",
      );

      expectNoHorizontalOverflow();
      await expectNoAxeViolations(container);
    },
    20_000,
  );

  it("renders /browsers on mobile with 0 axe violations and 0 overflow", async () => {
    setTheme("dark");
    await setViewport(VIEWPORTS.mobile);
    const { container } = await mountHub("/browsers", (queryClient) => {
      queryClient.setQueryData(
        browserFleetOverviewQuery().queryKey,
        SAMPLE_OVERVIEW,
      );
      queryClient.setQueryData(browserReportsQuery().queryKey, []);
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain("browser-cluster");
    }, 10_000);

    expectNoHorizontalOverflow();
    await expectNoAxeViolations(container);
  }, 20_000);

  it("revokes a cluster session when the operator clicks Revoke", async () => {
    setTheme("light");
    await setViewport(VIEWPORTS.desktop);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.includes("sessions.revoke") && init?.method === "POST") {
          return Promise.resolve(Response.json([{ result: { data: true } }]));
        }
        return Promise.resolve(
          Response.json([{ result: { data: SAMPLE_OVERVIEW } }]),
        );
      });

    const { container } = await mountHub("/browsers", (queryClient) => {
      queryClient.setQueryData(
        browserFleetOverviewQuery().queryKey,
        SAMPLE_OVERVIEW,
      );
      queryClient.setQueryData(browserReportsQuery().queryKey, []);
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain("sess-cluster-1");
    }, 10_000);

    const revokeBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Revoke",
    );
    expect(revokeBtn).toBeDefined();
    if (revokeBtn !== undefined) {
      await userEvent.click(revokeBtn);
    }

    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "Revoked session sess-cluster-1.",
      );
    }, 10_000);
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining("/api/browsers/trpc/sessions.revoke"),
      expect.objectContaining({ method: "POST" }),
    );
  }, 20_000);

  it("keeps typed spaces and reports an already-gone tab while doctor is pending", async () => {
    setTheme("light");
    await setViewport(VIEWPORTS.desktop);
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/trpc/doctor")) {
        return Promise.withResolvers<Response>().promise;
      }
      const data = url.includes("tabs.close") ? false : SAMPLE_OVERVIEW;
      return Promise.resolve(Response.json([{ result: { data } }]));
    });
    const { container } = await mountHub("/browsers", (queryClient) => {
      queryClient.setQueryData(
        browserFleetOverviewQuery().queryKey,
        SAMPLE_OVERVIEW,
      );
      queryClient.setQueryData(browserReportsQuery().queryKey, []);
    });
    const button = (label: string): HTMLButtonElement => {
      const found = [...container.querySelectorAll("button")].find(
        (btn) => btn.textContent?.trim() === label,
      );
      if (found === undefined) throw new Error(`No "${label}" button`);
      return found;
    };
    await vi.waitFor(() => button("Close tab"), 10_000);

    await userEvent.click(button("Run doctor"));
    await userEvent.click(button("Close tab"));
    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "Tab tab-cluster-1 was already gone.",
      );
    }, 10_000);
    expect(button("Running doctor…").disabled).toBe(true);

    const field = container.querySelector<HTMLInputElement>(
      ".hub-browsers-filters input",
    );
    if (field === null) throw new Error("No filter field");
    await userEvent.type(field, "Example Live");
    await vi.waitFor(() => {
      expect(field.value).toBe("Example Live");
    }, 10_000);
  }, 20_000);
});

describe("Hub browser failure reports", () => {
  it.each([VIEWPORTS.desktop, VIEWPORTS.mobile])(
    "leads from a failure in the list to its evidence at $width px",
    async (viewport) => {
      setTheme("dark");
      await setViewport(viewport);
      const [first, second] = FIXTURE_REPORT_SUMMARIES;
      if (first === undefined || second === undefined)
        throw new Error("The fixtures need two reports");
      const { container } = await mountHub(
        "/browsers?tab=failures",
        (queryClient) => {
          queryClient.setQueryData(
            browserFleetOverviewQuery().queryKey,
            SAMPLE_OVERVIEW,
          );
          queryClient.setQueryData(
            browserReportsQuery().queryKey,
            FIXTURE_REPORT_SUMMARIES,
          );
          for (const { id } of FIXTURE_REPORT_SUMMARIES)
            queryClient.setQueryData(
              browserReportQuery(id).queryKey,
              fixtureReportDetail(id),
            );
        },
      );
      const link = await vi.waitFor(() => {
        const found = container.querySelector<HTMLAnchorElement>(
          `a[href="/browsers/reports/${first.id}"]`,
        );
        if (found === null) throw new Error("No link to the report");
        return found;
      }, 10_000);
      expect(container.textContent).toContain(second.reason);
      expectNoHorizontalOverflow();
      await expectNoAxeViolations(container);

      await userEvent.click(link);
      await vi.waitFor(() => {
        const image = container.querySelector<HTMLImageElement>("main img");
        expect(image?.naturalWidth).toBe(640);
      }, 10_000);
      expect(container.textContent).toContain('click button "Post" (e12)');
      expect(container.textContent).toContain("403 POST");
      expectNoHorizontalOverflow();
      await expectNoAxeViolations(container);
    },
    20_000,
  );

  it("says why a report has no screenshot", async () => {
    const report = FIXTURE_REPORT_SUMMARIES.find(
      (summary) => !summary.hasScreenshot,
    );
    if (report === undefined) throw new Error("No report without a screenshot");
    const { container } = await mountHub(
      `/browsers/reports/${report.id}`,
      (queryClient) => {
        queryClient.setQueryData(
          browserReportQuery(report.id).queryKey,
          fixtureReportDetail(report.id),
        );
      },
    );
    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "Screenshot withheld: The page showed a password",
      );
    }, 10_000);
  }, 20_000);
});
