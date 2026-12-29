import type { LogbookEntry } from "@shepherdjerred/home-assistant";
import {
  HA_EXIT_CODES,
  emitHaErr,
  emitHaOut,
  withHaClient,
  type HaCommandDeps,
  type HaCommonOptions,
} from "#commands/ha/ha.ts";

export type HaTimeRangeOptions = HaCommonOptions & {
  readonly hours?: number | undefined;
  readonly entity?: string | undefined;
};

function resolveTimeWindow(
  rawHours: number | undefined,
  defaultHours: number,
  deps: HaCommandDeps,
): { readonly hours: number; readonly start: Date; readonly end: Date } | null {
  const hours = rawHours ?? defaultHours;
  if (!Number.isFinite(hours) || hours <= 0) {
    emitHaErr(deps, "Error: --hours must be a positive number.");
    return null;
  }
  const end = (deps.now ?? (() => new Date()))();
  const start = new Date(end.getTime() - hours * 60 * 60 * 1000);
  return { hours, start, end };
}

export async function haHistoryCommand(
  entityId: string | undefined,
  options: HaTimeRangeOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  if (entityId === undefined || !entityId.includes(".")) {
    emitHaErr(
      deps,
      "Error: expected <domain.entity> (e.g. `toolkit ha history sensor.office_temp --hours 12`).",
    );
    return HA_EXIT_CODES.error;
  }
  const window = resolveTimeWindow(options.hours, 24, deps);
  if (window === null) return HA_EXIT_CODES.error;

  const res = await withHaClient(options, deps, (client) =>
    client.getHistory([entityId], {
      start: window.start,
      end: window.end,
      significantChangesOnly: true,
    }),
  );
  if (!res.ok) return HA_EXIT_CODES.error;

  const series = res.value[0] ?? [];
  if (options.json === true) {
    emitHaOut(deps, JSON.stringify(series, null, 2));
    return HA_EXIT_CODES.ok;
  }
  if (series.length === 0) {
    emitHaOut(
      deps,
      `No history entries for ${entityId} in last ${String(window.hours)}h.`,
    );
    return HA_EXIT_CODES.ok;
  }
  for (const point of series) {
    const ts = point.last_changed ?? point.last_updated ?? "";
    emitHaOut(deps, `${ts.padEnd(32)} ${point.state}`);
  }
  return HA_EXIT_CODES.ok;
}

function formatLogbookLine(entry: LogbookEntry): string {
  const target = entry.entity_id ?? entry.context_domain ?? "system";
  const detail =
    entry.state ?? entry.context_service ?? entry.context_event_type ?? "event";
  return `${entry.when.padEnd(32)} ${target.padEnd(36)} ${detail}`;
}

export async function haLogbookCommand(
  options: HaTimeRangeOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  const window = resolveTimeWindow(options.hours, 6, deps);
  if (window === null) return HA_EXIT_CODES.error;

  const res = await withHaClient(options, deps, (client) =>
    client.getLogbook(options.entity, window.start, window.end),
  );
  if (!res.ok) return HA_EXIT_CODES.error;

  if (options.json === true) {
    emitHaOut(deps, JSON.stringify(res.value, null, 2));
    return HA_EXIT_CODES.ok;
  }
  if (res.value.length === 0) {
    emitHaOut(deps, `No logbook entries in last ${String(window.hours)}h.`);
    return HA_EXIT_CODES.ok;
  }
  for (const entry of res.value) {
    emitHaOut(deps, formatLogbookLine(entry));
  }
  return HA_EXIT_CODES.ok;
}

export async function haTemplateCommand(
  template: string | undefined,
  options: HaCommonOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  if (template === undefined || template.trim() === "") {
    emitHaErr(
      deps,
      "Error: expected a Jinja2 template string (e.g. `toolkit ha template '{{ states(\"sun.sun\") }}'`).",
    );
    return HA_EXIT_CODES.error;
  }
  const res = await withHaClient(options, deps, (client) =>
    client.renderTemplate(template),
  );
  if (!res.ok) return HA_EXIT_CODES.error;

  emitHaOut(
    deps,
    options.json === true
      ? JSON.stringify({ template, result: res.value }, null, 2)
      : res.value,
  );
  return HA_EXIT_CODES.ok;
}
