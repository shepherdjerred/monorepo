import { expect, test, vi } from "vitest";
import {
  IncidentDetailSchema,
  type IncidentDetail,
} from "@shepherdjerred/incidents/contract";
import { formatIncidents, readIncidents } from "#lib/ci/scorecard/incidents.ts";

const HOUR = 3600;
const start = Date.UTC(2026, 0, 2) / 1000;
const window = { since: start, until: start + 24 * HOUR };
const at = (hour: number) =>
  new Date((start + hour * HOUR) * 1000).toISOString();

function incident(
  number: number,
  system: string,
  hours: { declared: number; resolved: number | null; claimed: number | null },
): IncidentDetail {
  const { declared, resolved, claimed } = hours;
  const identifier = `INC-${String(number)}`;
  return IncidentDetailSchema.parse({
    id: identifier,
    number,
    identifier,
    kind: "incident",
    title: identifier,
    severity: "sev2",
    status: resolved === null ? "investigating" : "resolved",
    systems: [system],
    components: [],
    source: "manual",
    command: {
      state: "none",
      commander: null,
      dispatcher: null,
      leaseExpiresAt: null,
      takeoverEligibleAt: at(declared),
    },
    affectedCount: 0,
    firingSignals: 0,
    declaredAt: at(declared),
    updatedAt: at(declared),
    resolvedAt: resolved === null ? null : at(resolved),
    scheduledStart: null,
    scheduledEnd: null,
    revision: 1,
    url: "https://hub.example/incidents",
    summary: "s",
    impact: null,
    exitCondition: "e",
    suspect: null,
    creator: null,
    resolutionNote: null,
    mitigatedAt: null,
    affected: [],
    links: [],
    signals: [],
    timeline:
      claimed === null
        ? []
        : [
            {
              id: identifier,
              seq: 1,
              type: "claimed",
              actor: null,
              body: null,
              data: null,
              createdAt: at(claimed),
            },
          ],
  });
}

test("unions open time inside the window and times the first claim", async () => {
  const incidents = [
    // Declared before the window: clipped, and no claim read for it.
    incident(1, "main-ci", { declared: -5, resolved: 2, claimed: null }),
    incident(2, "main-ci", { declared: 1, resolved: 4, claimed: 2 }),
    // Overlaps INC-2, so the shared hour counts once.
    incident(3, "main-ci", { declared: 3, resolved: 5, claimed: null }),
    incident(4, "delivery", { declared: 20, resolved: null, claimed: 20.5 }),
  ];
  const byRef = vi.fn((ref: string) => {
    const found = incidents.find((entry) => entry.identifier === ref);
    if (found === undefined) throw new Error(`no ${ref}`);
    return Promise.resolve(found);
  });
  const card = await readIncidents(window, {
    list: () => Promise.resolve(incidents),
    byRef,
  });
  expect(card.openHours).toEqual({ "main-ci": 5, delivery: 4 });
  expect(card.declared).toBe(3);
  expect(card.unclaimed).toBe(1);
  expect(card.firstClaim).toEqual({
    count: 2,
    p50Seconds: 0.5 * HOUR,
    p90Seconds: HOUR,
  });
  expect(byRef).toHaveBeenCalledTimes(3);
  expect(formatIncidents(card).join("\n")).toContain("main-ci           5.0h");
});
