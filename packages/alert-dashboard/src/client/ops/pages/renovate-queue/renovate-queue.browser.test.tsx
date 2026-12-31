import {
  RenovateFacetSchema,
  type RenovateFacet,
} from "@shepherdjerred/ops-model/facets.ts";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { opsKeys, renovateViewQuery } from "#client/ops/ops-api.ts";
import {
  createHubMountHarness,
  installHubJsdomGlobals,
} from "#client/test-mount.tsx";
import { InstantTextSchema, systemClock } from "#shared/time";
import { volumeRenovateFacet } from "#test-fixtures/renovate-volume";

installHubJsdomGlobals();
const { mount, cleanup } = createHubMountHarness();
afterEach(cleanup);

const NOW = InstantTextSchema.parse(systemClock.now().toString());

/** `FIXTURE_OPS_FACETS` reads files with Bun, which a browser cannot. */
const BASE = RenovateFacetSchema.parse({
  issueNumber: null,
  truncated: false,
  lookupWarnings: [],
  deprecations: [],
  counts: {
    "awaiting-approval": 0,
    "pending-checks": 0,
    "rate-limited": 0,
    "awaiting-schedule": 0,
    errored: 0,
    "edited-blocked": 0,
    ignored: 0,
  },
  openPrCount: 0,
  merged7dCount: 0,
  merged30dCount: 0,
  medianMergeHours: null,
  llmEnrichedCount: 0,
  llmBreakingCount: 0,
  ecosystemCounts: {},
  updateTypeCounts: {},
  items: [],
  recentMerged: [],
});

function scan(landed: readonly string[] = []): RenovateFacet {
  const facet = volumeRenovateFacet(BASE, systemClock.now().epochMilliseconds);
  if (facet.ranking === undefined) throw new Error("Missing ranking");
  const { snapshot } = facet.ranking;
  return {
    ...facet,
    ranking: {
      ...facet.ranking,
      snapshot: {
        ...snapshot,
        candidates: snapshot.candidates.filter(
          ({ name }) => !landed.includes(name),
        ),
      },
    },
  };
}

function envelope(data: RenovateFacet) {
  return {
    key: "renovate",
    generatedAt: NOW,
    receivedAt: NOW,
    stale: false,
    data,
  };
}

type Client = Parameters<NonNullable<Parameters<typeof mount>[1]>>[0];

async function openQueue(url: string, flag: "on" | "failed" = "on") {
  let client: Client | undefined;
  const { container, router } = await mount(url, (queryClient) => {
    client = queryClient;
    queryClient.setQueryData(opsKeys.facet("renovate"), envelope(scan()));
    const { queryKey } = renovateViewQuery();
    if (flag === "on") {
      queryClient.setQueryData(queryKey, { grouped: true });
    } else {
      queryClient
        .getQueryCache()
        .build(queryClient, { queryKey })
        .setState({ status: "error", error: new Error("No answer") });
    }
  });
  await vi.waitFor(() => {
    expect(container.querySelector("tr[data-key]")).not.toBeNull();
  });
  const twist = (name: string): HTMLButtonElement => {
    const found = [
      ...container.querySelectorAll<HTMLButtonElement>("button.ui-twist"),
    ].find((button) =>
      button.getAttribute("aria-label")?.endsWith(`details for ${name}`),
    );
    if (found === undefined) throw new Error(`No row for ${name}`);
    return found;
  };
  return {
    router,
    container,
    isOpen: (name: string) =>
      twist(name).getAttribute("aria-expanded") === "true",
    click: async (name: string) => {
      await act(async () => {
        twist(name).click();
        await Promise.resolve();
      });
    },
    refresh: async (data: RenovateFacet) => {
      await act(async () => {
        client?.setQueryData(opsKeys.facet("renovate"), envelope(data));
        await Promise.resolve();
      });
    },
  };
}

describe("the grouped queue while it is open", () => {
  it("keeps updates visible while recent GitHub merges are unavailable", async () => {
    const queue = await openQueue("/renovate");
    const message = "Recent dependency merges are unavailable from GitHub.";
    await queue.refresh({ ...scan(), mergeHistoryAvailable: false });
    await vi.waitFor(
      () => {
        expect(queue.container.textContent).toContain(message);
        expect(queue.container.textContent).not.toContain("Recent merges (0)");
        expect(queue.container.querySelector("tr[data-key]")).not.toBeNull();
      },
      { timeout: 10_000 },
    );
    await queue.refresh({ ...scan(), mergeHistoryAvailable: true });
    await vi.waitFor(
      () => {
        expect(queue.container.textContent).not.toContain(message);
        expect(queue.container.textContent).toContain("Recent merges (0)");
      },
      { timeout: 10_000 },
    );
  });

  it("keeps a row open when a refresh lands any one of its updates", async () => {
    const queue = await openQueue("/renovate");
    await queue.click("@telemetry/*");
    expect(queue.isOpen("@telemetry/*")).toBe(true);
    await queue.refresh(scan());
    expect(queue.isOpen("@telemetry/*")).toBe(true);
    for (const name of ["core", "logs", "metrics", "node", "proto", "traces"]) {
      await queue.refresh(scan([`@telemetry/${name}`]));
      expect(queue.isOpen("@telemetry/*")).toBe(true);
    }
    expect(queue.isOpen("Forum security announcement")).toBe(false);
  });

  it("follows a new link after a row was opened by hand", async () => {
    const queue = await openQueue("/renovate?expand=session-store");
    expect(queue.isOpen("session-store")).toBe(true);
    await queue.click("session-store");
    await queue.click("@telemetry/*");
    expect(queue.isOpen("session-store")).toBe(false);
    await act(async () => {
      await queue.router.navigate({
        to: "/renovate",
        search: { expand: "waited-out" },
      });
    });
    expect(queue.isOpen("waited-out")).toBe(true);
    expect(queue.isOpen("@telemetry/*")).toBe(true);
    expect(queue.isOpen("session-store")).toBe(false);
  });

  it("shows the grouped view when the flag request fails", async () => {
    const queue = await openQueue("/renovate", "failed");
    expect(queue.isOpen("session-store")).toBe(false);
  });
});
