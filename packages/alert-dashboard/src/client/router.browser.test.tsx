import { PLATFORM_SURFACES } from "@shepherdjerred/ops-model/tool-links.ts";
import { createMemoryHistory } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registry } from "./modules.ts";
import { createHubRouter } from "./router.tsx";
import {
  createHubMountHarness,
  installHubJsdomGlobals,
} from "./test-mount.tsx";

/** The router after it resolved `url`: the leaf route, its params and search. */
async function resolve(url: string) {
  const router = createHubRouter(
    createMemoryHistory({ initialEntries: [url] }),
  );
  await router.load();
  const leaf = router.state.matches.at(-1);
  return {
    href: router.state.location.href,
    routeId: leaf?.routeId,
    params: leaf?.params,
    search: leaf?.search,
  };
}

installHubJsdomGlobals();

const { mount, cleanup } = createHubMountHarness();
afterEach(cleanup);

/** The page's `main`, once it has rendered (a page chunk loads lazily). */
async function mainText(container: HTMLElement): Promise<string> {
  await vi.waitFor(() => {
    expect(container.querySelector("#content main")).not.toBeNull();
  });
  return container.querySelector("#content main")?.textContent ?? "";
}

describe("the LLM console's routes", () => {
  it.each([
    "/llm",
    "/llm/traces",
    "/llm/spend",
    "/llm/policies",
    "/llm/models",
    "/llm/fleet",
  ])("resolves %s to its own page", async (path) => {
    await expect(resolve(path)).resolves.toMatchObject({ routeId: path });
  });
});

describe("Hub's route tree", () => {
  it("declares every page Hub serves, under its URL", () => {
    const router = createHubRouter(createMemoryHistory());
    expect(Object.keys(router.routesByPath).toSorted()).toEqual(
      [
        "/",
        "/overview",
        "/investigate",
        "/cluster",
        "/services",
        "/services/$id",
        "/services/new",
        "/monorepo",
        "/code-review",
        "/flow",
        "/delivery",
        "/renovate",
        "/product",
        "/ai",
        "/maintenance",
        "/merge",
        "/review",
        "/reports",
        "/reports/runs/$id",
        "/reports/digests/$kind/$periodKey",
        "/reports/mail/$id",
        "/alerts",
        "/alerts/$id",
        "/house",
        "/history",
        "/system",
        "/the-storm",
        "/promotion",
        "/kit",
        "/kit/detail",
        "/incidents",
        "/incidents/maintenance",
        "/incidents/history",
        "/incidents/new",
        "/incidents/$ref",
        "/agents",
        "/agents/graph",
        "/agents/archive",
        "/agents/$key",
        "/browsers",
        "/browsers/reports/$reportId",
        "/llm",
        "/llm/traces",
        "/llm/policies",
        "/llm/spend",
        "/brim/$",
        "/brim/sessions/$",
        "/brim/usage",
        "/llm/models",
        "/llm/fleet",
        "/security",
        "/security/findings",
        "/security/findings/$ref",
        "/security/$project",
        "/security/$project/overview",
        "/security/$project/decisions",
        "/security/$project/findings",
        "/security/$project/findings/$ref",
        "/security/$project/scans",
        "/security/$project/learnings",
        "/security/$project/settings",
        "/experiments",
        "/experiments/new",
        "/experiments/$id",
      ].toSorted(),
    );
  });

  it("points every sidebar and palette entry at a declared route", () => {
    const router = createHubRouter(createMemoryHistory());
    const paths = new Set(Object.keys(router.routesByPath));
    for (const item of registry.nav) expect(paths).toContain(item.to);
    // Every console's switcher and palette link to these.
    for (const { path } of PLATFORM_SURFACES.hubModules) {
      expect(paths).toContain(path);
    }
  });

  it("resolves detail pages with their path parameters", async () => {
    await expect(resolve("/services/scout-for-lol")).resolves.toMatchObject({
      routeId: "/services/$id",
      params: { id: "scout-for-lol" },
    });
    await expect(
      resolve("/reports/runs/main-vuln-scan-weekly%3Alatest"),
    ).resolves.toMatchObject({
      params: { id: "main-vuln-scan-weekly:latest" },
    });
    await expect(
      resolve("/reports/digests/daily/2026-11-21"),
    ).resolves.toMatchObject({
      params: { kind: "daily", periodKey: "2026-11-21" },
    });
    await expect(resolve("/incidents/INC-12")).resolves.toMatchObject({
      routeId: "/incidents/$ref",
      params: { ref: "INC-12" },
    });
    await expect(resolve("/incidents/new")).resolves.toMatchObject({
      routeId: "/incidents/new",
    });
    await expect(
      resolve("/agents/claude-code%3Asess-1?tab=links"),
    ).resolves.toMatchObject({
      routeId: "/agents/$key",
      params: { key: "claude-code:sess-1" },
      search: { tab: "links" },
    });
    await expect(
      resolve("/security/monorepo/findings/SEC-1"),
    ).resolves.toMatchObject({
      routeId: "/security/$project/findings/$ref",
      params: { project: "monorepo", ref: "SEC-1" },
    });
    await expect(resolve("/security/findings")).resolves.toMatchObject({
      routeId: "/security/findings",
    });
    await expect(resolve("/security/findings/SEC-1")).resolves.toMatchObject({
      routeId: "/security/findings/$ref",
      params: { ref: "SEC-1" },
    });
    await expect(resolve("/security/monorepo/scans")).resolves.toMatchObject({
      routeId: "/security/$project/scans",
      params: { project: "monorepo" },
    });
    await expect(
      resolve("/browsers?host=macbook&tab=sessions"),
    ).resolves.toMatchObject({
      routeId: "/browsers",
      search: { host: "macbook", tab: "sessions" },
    });
  });

  it("validates search parameters: an invalid value is dropped, free text stays text", async () => {
    const reports = await resolve(
      "/reports?tab=bogus&verdict=changed&hasPr=1&q=1234",
    );
    expect(reports.search).toMatchObject({
      tab: undefined,
      verdict: "changed",
      hasPr: "1",
      q: "1234",
    });
    const cluster = await resolve("/cluster?tab=storage&range=forever");
    expect(cluster.search).toMatchObject({ tab: "storage", range: undefined });
    // A malformed alert filter is kept, so the page can say it is invalid.
    const alerts = await resolve("/alerts?state=typo");
    expect(alerts.search).toMatchObject({ state: "typo" });
  });

  it("serves an unknown path, and Experiments before it is configured, as not found inside the shell", async () => {
    for (const url of ["/nope", "/experiments", "/experiments/new"]) {
      const { container } = await mount(url);
      expect(await mainText(container)).toBe("Page not found.");
      expect(
        container.querySelector('nav[aria-label="Primary navigation"]'),
      ).not.toBeNull();
    }
  });

  it("moves focus to the new page's title after a navigation, not on first load", async () => {
    const { router, container } = await mount("/kit");
    await vi.waitFor(() => {
      expect(container.querySelector("#main-heading")?.textContent).toBe(
        "Console kit",
      );
    }, 10_000);
    expect(document.activeElement).toBe(document.body);

    await act(async () => {
      await router.navigate({ href: "/kit/detail" });
    });
    await vi.waitFor(() => {
      const heading = container.querySelector("#main-heading");
      expect(heading?.textContent).toBe("KubePodCrashLooping");
      expect(document.activeElement).toBe(heading);
    }, 10_000);
  }, 30_000);

  // Last: a redirect counts as a navigation, so the router keeps waiting to
  // focus the new page's heading after this test unmounts the app.
  it("sends retired URLs on with the query string and fragment intact", async () => {
    for (const [from, to] of [
      ["/overview?show=waiting", "/?show=waiting"],
      ["/ai?range=30d", "/llm/spend?range=30d&reported=open"],
      ["/delivery?range=30d#signals-work", "/flow?range=30d#signals-work"],
      ["/services/cloudflare?range=24h", "/services/networking?range=24h"],
      ["/brim", "/llm"],
      [
        "/brim?from=tracker&returnTo=%2Fissues%2FAI-1#quotas",
        "/llm?from=tracker&returnTo=%2Fissues%2FAI-1#quotas",
      ],
      ["/brim/priorities", "/llm"],
      ["/brim/sessions?from=tracker", "/llm/traces?from=tracker"],
      ["/brim/sessions/4/requests/9", "/llm/traces"],
      ["/brim/usage?from=tracker", "/llm/spend?from=tracker"],
    ] as const) {
      const { router } = await mount(from);
      await vi.waitFor(() => {
        expect(router.state.location.href).toBe(to);
      });
      // Replaced, not pushed: Back leaves the app rather than bouncing.
      expect(router.history.length).toBe(1);
    }
  });
});
