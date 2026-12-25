import { z } from "zod";

/**
 * Route views and slow API calls from the operator consoles.
 *
 * Only the tailnet console listener accepts them, and they are stored apart
 * from web analytics events. Never collected: page URLs, IDs, query strings,
 * search or issue text, error messages, tokens, IP addresses, or who is
 * signed in.
 */
export const CONSOLE_TELEMETRY_PATH = "/api/v1/console-telemetry";
export const MAX_CONSOLE_TELEMETRY_BODY_BYTES = 32 * 1024;
/** Longer waits are stored as this long, and marked. */
export const MAX_CONSOLE_DURATION_MS = 60 * 60 * 1000;

const MAX_EVENTS = 50;
/** Faster calls are not reported. */
const SLOW_CALL_MS = 500;
/** A laptop that slept can send late. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

const EventBaseSchema = z.strictObject({
  /** Random per event, so a resent batch is stored once. */
  id: z.uuidv4(),
  /** How long before sending it happened. The server owns the clock. */
  ageMs: z.number().int().min(0).max(MAX_AGE_MS),
  route: z.string().min(1).max(128),
});

export const ConsoleTelemetryEventSchema = z.discriminatedUnion("event", [
  EventBaseSchema.extend({
    event: z.literal("console_route_view"),
    view: z.enum(["load", "navigate"]),
    outcome: z.enum(["usable", "error", "abandoned"]),
    /** Time until the page was usable, failed, or was left. */
    durationMs: z.number().int().min(0),
  }),
  EventBaseSchema.extend({
    event: z.literal("console_api_slow"),
    procedure: z.string().min(1).max(128),
    outcome: z.enum(["ok", "error", "aborted"]),
    durationMs: z.number().int().min(SLOW_CALL_MS),
    /** Calls that shared the HTTP request. */
    batchSize: z.number().int().min(1).max(100),
    /** The page does not wait for this call. */
    optional: z.boolean(),
  }),
]);
export type ConsoleTelemetryEvent = z.infer<typeof ConsoleTelemetryEventSchema>;

/** Events are checked one at a time, so a bad one does not lose the rest. */
export const ConsoleTelemetryRequestSchema = z.strictObject({
  /** Random per browser and console. Clearing site data resets it. */
  clientId: z.uuidv4(),
  events: z.array(z.unknown()).min(1).max(MAX_EVENTS),
});
