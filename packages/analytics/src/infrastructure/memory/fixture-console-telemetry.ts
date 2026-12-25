import type { ConsoleTelemetryRow } from "#infrastructure/repository.ts";
import { HOUR_MS } from "#infrastructure/time-helpers.ts";

const BASE = {
  console: "test-engine",
  clientId: "00000000-0000-4000-8000-000000000001",
  browser: "Chrome",
  durationCapped: false,
  deviceType: "desktop",
} as const;

/** Six days of views of a slow console page and a quick one. */
export function buildConsoleTelemetryRows(now: Date): ConsoleTelemetryRow[] {
  return Array.from({ length: 24 }, (_, i): ConsoleTelemetryRow[] => {
    const occurredAt = new Date(now.getTime() - (i + 1) * 6 * HOUR_MS);
    const view = {
      ...BASE,
      occurredAt,
      event: "console_route_view",
      view: i % 3 === 0 ? "load" : "navigate",
      procedure: null,
      batchSize: null,
      optional: null,
    } as const;
    const abandoned = i % 4 === 0;
    return [
      {
        ...view,
        id: crypto.randomUUID(),
        route: "/",
        outcome: abandoned ? "abandoned" : "usable",
        durationMs: abandoned ? 20_000 + i * 500 : 8000 + i * 400,
      },
      {
        ...view,
        id: crypto.randomUUID(),
        route: "/runs/$runId",
        outcome: i === 5 ? "error" : "usable",
        durationMs: 300 + i * 20,
      },
      {
        ...BASE,
        id: crypto.randomUUID(),
        occurredAt,
        event: "console_api_slow",
        route: "/",
        outcome: abandoned ? "aborted" : "ok",
        durationMs: 7500 + i * 400,
        view: null,
        procedure: "overview.workspaces",
        batchSize: 3,
        optional: false,
      },
    ];
  }).flat();
}
