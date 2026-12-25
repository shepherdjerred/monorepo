import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import {
  ConsoleTelemetryEventSchema,
  MAX_CONSOLE_DURATION_MS,
  type ConsoleTelemetryEvent,
} from "#shared/console-telemetry.ts";
import type { ConsoleTelemetryRow } from "#infrastructure/repository.ts";
import { parseUserAgent } from "#domain/user-agent.ts";

type Console = (typeof CONSOLES)[number];
type NameKind = "route" | "procedure";
type DropReason = "extra_field" | "too_old" | "invalid";

const UNKNOWN_NAME = "unknown";

/** The console a browser `Origin` belongs to. The page cannot claim another. */
export function consoleForOrigin(
  origin: string | undefined,
): Console | undefined {
  return CONSOLES.find((entry) => entry.origin === origin);
}

function parseEvent(raw: unknown): ConsoleTelemetryEvent | DropReason {
  const parsed = ConsoleTelemetryEventSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const { issues } = parsed.error;
  if (issues.some(({ code }) => code === "unrecognized_keys")) {
    return "extra_field";
  }
  return issues.some(
    ({ code, path }) => code === "too_big" && path[0] === "ageMs",
  )
    ? "too_old"
    : "invalid";
}

/**
 * Checks each event by itself. A name reaches storage only if the catalog
 * lists it, so a raw URL or an ID sent as a route is stored as `unknown`.
 */
export function toConsoleTelemetryRows(
  request: { readonly clientId: string; readonly events: readonly unknown[] },
  context: {
    readonly console: Console;
    readonly userAgent: string | undefined;
    readonly now: Date;
  },
): {
  readonly rows: ConsoleTelemetryRow[];
  readonly dropped: DropReason[];
  readonly unknownNames: NameKind[];
} {
  const { browser, deviceType } = parseUserAgent(context.userAgent);
  const rows: ConsoleTelemetryRow[] = [];
  const dropped: DropReason[] = [];
  const unknownNames: NameKind[] = [];
  const known = (
    kind: NameKind,
    names: readonly string[],
    value: string,
  ): string => {
    if (names.includes(value)) return value;
    unknownNames.push(kind);
    return UNKNOWN_NAME;
  };

  for (const raw of request.events) {
    const event = parseEvent(raw);
    if (typeof event === "string") {
      dropped.push(event);
      continue;
    }
    rows.push({
      id: event.id,
      occurredAt: new Date(context.now.getTime() - event.ageMs),
      console: context.console.id,
      clientId: request.clientId,
      event: event.event,
      route: known("route", context.console.routes, event.route),
      outcome: event.outcome,
      durationMs: Math.min(event.durationMs, MAX_CONSOLE_DURATION_MS),
      durationCapped: event.durationMs > MAX_CONSOLE_DURATION_MS,
      ...(event.event === "console_route_view"
        ? { view: event.view, procedure: null, batchSize: null, optional: null }
        : {
            view: null,
            procedure: known(
              "procedure",
              context.console.procedures,
              event.procedure,
            ),
            batchSize: event.batchSize,
            optional: event.optional,
          }),
      browser,
      deviceType,
    });
  }
  return { rows, dropped, unknownNames };
}
