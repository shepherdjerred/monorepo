import type { HubToolkitRouter } from "#lib/hub/trpc-contract.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import { z } from "zod";

import { timedFetch } from "#lib/trpc-link.ts";

export const AlertScopeSchema = z.enum(["ops", "house", "all"]);
export const SuppressionStateSchema = z.enum([
  "none",
  "silenced",
  "inhibited",
  "unprocessed",
]);
const LifecycleStateSchema = z.enum(["open", "resolved"]);
const SeveritySchema = z.enum(["critical", "warning", "info", "unknown"]);

const AlertSchema = z.object({
  id: z.string(),
  fingerprint: z.string(),
  alertname: z.string(),
  namespace: z.string().nullable(),
  severity: SeveritySchema,
  summary: z.string(),
  lifecycleState: LifecycleStateSchema,
  suppressionState: SuppressionStateSchema,
  resolutionSource: z.enum(["webhook", "reconciled"]).nullable(),
  openedAt: z.string(),
  resolvedAt: z.string().nullable(),
  lastSeenAt: z.string(),
  generatorUrl: z.string().nullable(),
  labels: z.record(z.string(), z.string()),
  annotations: z.record(z.string(), z.string()),
});
const AlertListSchema = z.object({
  items: z.array(AlertSchema),
  nextCursor: z.string().nullable(),
});
const EventSchema = z.object({
  id: z.string(),
  occurrenceId: z.string(),
  type: z.string(),
  occurredAt: z.string(),
  source: z.string(),
  detail: z.record(z.string(), z.unknown()).nullable(),
});
const AlertDetailSchema = AlertSchema.extend({ events: z.array(EventSchema) });
const RequestedLimitSchema = z.coerce.number().int().positive();
const TrpcErrorDataSchema = z.object({ httpStatus: z.number().optional() });

export type Alert = z.infer<typeof AlertSchema>;
export type AlertDetail = z.infer<typeof AlertDetailSchema>;

const REQUEST_TIMEOUT_MS = 15_000;

function baseUrl(): string {
  return z
    .url()
    .parse(Bun.env["ALERT_DASHBOARD_URL"] ?? APP_HOSTS.hub)
    .replace(/\/$/u, "");
}

function createAlertsClient() {
  return createTRPCClient({
    router: routerType<HubToolkitRouter>(),
    links: [
      httpLink({
        url: `${baseUrl()}/trpc`,
        fetch: timedFetch(REQUEST_TIMEOUT_MS),
      }),
    ],
  });
}

function wrapAlertsError(error: unknown): never {
  if (error instanceof TRPCClientError) {
    const data: unknown = error.data;
    const status = TrpcErrorDataSchema.safeParse(data).data?.httpStatus;
    throw new Error(
      `Alerts API returned ${String(status ?? error.message)}: ${error.message}`,
      { cause: error },
    );
  }
  throw error;
}

function parseRequestedLimit(
  query: Readonly<Record<string, string>>,
): number | undefined {
  if (query["scope"] !== undefined) {
    AlertScopeSchema.parse(query["scope"]);
  }
  if (query["suppressionState"] !== undefined) {
    SuppressionStateSchema.parse(query["suppressionState"]);
  }
  const rawLimit = query["limit"];
  return rawLimit === undefined || rawLimit === "all"
    ? undefined
    : RequestedLimitSchema.parse(rawLimit);
}

const OPTIONAL_STRING_KEYS = [
  "alertname",
  "namespace",
  "search",
  "openedFrom",
  "openedTo",
  "resolvedFrom",
  "resolvedTo",
] as const;

function parseOptionalEnum<T extends z.ZodType>(
  value: string | undefined,
  schema: T,
): z.infer<T> | undefined {
  return value === undefined ? undefined : schema.parse(value);
}

function buildAlertPageInput(
  query: Readonly<Record<string, string>>,
  pageSize: number,
  cursor: string | undefined,
) {
  const scope = parseOptionalEnum(query["scope"], AlertScopeSchema);
  const suppressionState = parseOptionalEnum(
    query["suppressionState"],
    SuppressionStateSchema,
  );
  const rawLifecycle = query["lifecycleState"];
  const lifecycleState =
    rawLifecycle === undefined || rawLifecycle === "all"
      ? undefined
      : LifecycleStateSchema.parse(rawLifecycle);
  const severity = parseOptionalEnum(query["severity"], SeveritySchema);
  const stringFilters: Partial<
    Record<(typeof OPTIONAL_STRING_KEYS)[number], string>
  > = {};
  for (const key of OPTIONAL_STRING_KEYS) {
    const value = query[key];
    if (value !== undefined) stringFilters[key] = value;
  }
  return {
    limit: pageSize,
    ...(cursor === undefined ? {} : { cursor }),
    ...(scope === undefined ? {} : { scope }),
    ...(lifecycleState === undefined ? {} : { lifecycleState }),
    ...(suppressionState === undefined ? {} : { suppressionState }),
    ...(severity === undefined ? {} : { severity }),
    ...stringFilters,
  };
}

export async function listAlerts(
  query: Readonly<Record<string, string>>,
): Promise<readonly Alert[]> {
  const requestedLimit = parseRequestedLimit(query);
  const pageSize = Math.min(requestedLimit ?? 100, 100);
  const client = createAlertsClient();
  const alerts: Alert[] = [];
  const seenCursors = new Set<string>();
  let cursor = query["cursor"];
  if (cursor !== undefined) seenCursors.add(cursor);
  do {
    const input = buildAlertPageInput(query, pageSize, cursor);
    let raw: unknown;
    try {
      raw = await client.alerts.list.query(input);
    } catch (error) {
      wrapAlertsError(error);
    }
    const result = AlertListSchema.parse(raw);
    alerts.push(...result.items);
    if (requestedLimit !== undefined && alerts.length >= requestedLimit)
      return alerts.slice(0, requestedLimit);
    if (result.nextCursor === null) {
      cursor = undefined;
      continue;
    }
    if (seenCursors.has(result.nextCursor))
      throw new Error("Alerts API repeated a pagination cursor");
    seenCursors.add(result.nextCursor);
    cursor = result.nextCursor;
  } while (cursor !== undefined);
  return alerts;
}

export async function getAlert(id: string): Promise<AlertDetail> {
  const client = createAlertsClient();
  let raw: unknown;
  try {
    raw = await client.alerts.byId.query({ id });
  } catch (error) {
    wrapAlertsError(error);
  }
  return AlertDetailSchema.parse(raw);
}
