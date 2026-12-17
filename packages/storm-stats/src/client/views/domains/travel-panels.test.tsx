import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test } from "vitest";
import type {
  ProtectionDenialsResponse,
  WorldChangesResponse,
} from "@shepherdjerred/storm-stats/shared/travel-contract.ts";
import { ViewerRoleContext } from "@shepherdjerred/storm-stats/client/api.ts";
import { TravelPanels } from "./travel-panels.tsx";

const GENERATED_AT = "2026-12-10T20:00:00.000Z";

const WORLD_CHANGES: WorldChangesResponse = {
  generatedAt: GENERATED_AT,
  window: "7d",
  totalChanges: 42,
  unexpectedChanges: 3,
  uniquePlayers: 9,
  routes: [
    {
      fromWorld: "frontier",
      toWorld: "world_nether",
      cause: "nether_portal",
      route: null,
      changes: 20,
      unexpected: 0,
    },
    {
      fromWorld: "frontier",
      toWorld: "world",
      cause: "command",
      route: "spawn",
      changes: 12,
      unexpected: 0,
    },
  ],
  anomalies: [
    { anomaly: "nether_origin_mismatch", count: 3 },
    { anomaly: "nether_origin_missing", count: 0 },
    { anomaly: "unsanctioned_entry", count: 0 },
  ],
  daily: [{ day: "2026-12-10", changes: 42, unexpected: 3 }],
};

const PROTECTION: ProtectionDenialsResponse = {
  generatedAt: GENERATED_AT,
  window: "7d",
  totalDenials: 17,
  byAction: [{ action: "open_container", count: 17 }],
  byReason: [{ reason: "claim", count: 17 }],
  byLand: [{ land: "town", count: 17 }],
  breakdown: [
    { action: "open_container", reason: "claim", land: "town", count: 17 },
  ],
  daily: [{ day: "2026-12-10", denials: 17 }],
};

function render(): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(
    ["storm-stats", "public", "/api/v1/world-changes?window=7d"],
    { kind: "data", value: WORLD_CHANGES },
  );
  client.setQueryData(
    ["storm-stats", "public", "/api/v1/protection-denials?window=7d"],
    { kind: "data", value: PROTECTION },
  );
  try {
    return renderToStaticMarkup(
      <ViewerRoleContext value="public">
        <QueryClientProvider client={client}>
          <TravelPanels window="7d" windowLabel="7 Days" />
        </QueryClientProvider>
      </ViewerRoleContext>,
    );
  } finally {
    client.clear();
  }
}

test("TravelPanels renders world travel routes and protection refusals", () => {
  const html = render();
  expect(html).toContain("World Travel (7 Days)");
  expect(html).toContain("42 world changes");
  expect(html).toContain("Nether Origin Mismatch: 3");
  expect(html).toContain("Frontier → The Nether");
  expect(html).toContain("Spawn");
  expect(html).toContain("Protection (7 Days)");
  expect(html).toContain("17 refused actions");
  expect(html).toContain("Open Container");
});
