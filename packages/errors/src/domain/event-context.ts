import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import {
  grafanaLokiWorkloadExploreUrl,
  grafanaTempoTraceExploreUrl,
  releaseSourceLink,
  temporalRunLink,
} from "@shepherdjerred/ops-model/links/evidence.ts";
import { TOOL_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { z } from "zod";
import type { NormalizedSentryEvent } from "#domain/envelope-normalize.ts";
import type { EventLink } from "#shared/event-contract.ts";

const services = new ServiceIndex();

/** Tags that name the work that failed, most specific first. */
const OPERATION_TAGS = ["operation", "activity", "activityType", "component"];

const TRACE_ID = /^(?!0{32})[\da-f]{32}$/u;
/** A pod of a Deployment (`-<hash>-<id>`) or a StatefulSet (`-<ordinal>`). */
const POD_NAME = /^[a-z\d][a-z\d.-]*-(?:[a-z\d]{6,10}-[a-z\d]{5}|\d+)$/u;

const TraceContextSchema = z.object({
  trace_id: z.string().regex(TRACE_ID),
  origin: z.string().optional(),
});

function present(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** What was running: the operation, Temporal Activity or component. */
export function eventOperation(
  event: Pick<NormalizedSentryEvent, "tags">,
): string | null {
  for (const name of OPERATION_TAGS) {
    const value = present(event.tags[name]);
    if (value !== null) return value;
  }
  return null;
}

/** The HTTP method and route, such as `POST /trpc/issues.update`. */
export function eventRequestLine(
  event: Pick<NormalizedSentryEvent, "tags" | "request">,
): string | null {
  const requestUrl = text(event.request?.["url"]);
  const pathname =
    requestUrl === undefined ? undefined : URL.parse(requestUrl)?.pathname;
  const method =
    present(event.tags["method"]) ?? present(text(event.request?.["method"]));
  const route = present(event.tags["route"]) ?? present(pathname);
  if (route === null) return null;
  return method === null ? route : `${method} ${route}`;
}

/** The trace the event belongs to, when it was exported to Tempo. */
function exportedTraceId(contexts: Record<string, unknown>): string | null {
  const parsed = TraceContextSchema.safeParse(contexts["trace"]);
  // Sentry's own tracer sets `origin`, and its traces never reach Tempo.
  return parsed.success && parsed.data.origin === undefined
    ? parsed.data.trace_id
    : null;
}

/** A service with one namespace per stage logs only in the event's own. */
function eventNamespaces(
  projectSlug: string,
  environment: string | null,
): readonly string[] {
  const namespaces = services.byBugsinkProject(projectSlug)?.namespaces ?? [];
  const stage = environment === "production" ? "prod" : environment;
  const own = namespaces.filter((name) => name.endsWith(`-${String(stage)}`));
  return own.length > 0 ? own : namespaces;
}

/** Links to the evidence around an event. Each needs data the event carries. */
export function eventLinks(
  event: NormalizedSentryEvent,
  projectSlug: string,
): EventLink[] {
  const links: EventLink[] = [];
  const atMs = event.timestamp.getTime();
  const grafanaUrl = TOOL_HOSTS.grafana;

  const traceId = exportedTraceId(event.contexts);
  if (traceId !== null) {
    links.push({
      kind: "trace",
      label: "Trace",
      url: grafanaTempoTraceExploreUrl({ grafanaUrl, traceId, atMs }),
    });
  }

  const namespaces = eventNamespaces(projectSlug, event.environment);
  if (namespaces.length > 0) {
    const host = event.rawData["server_name"];
    links.push({
      kind: "logs",
      label: "Logs",
      url: grafanaLokiWorkloadExploreUrl({
        grafanaUrl,
        namespaces,
        pod: typeof host === "string" && POD_NAME.test(host) ? host : undefined,
        atMs,
      }),
    });
  }

  const workflowId = present(event.tags["workflowId"]);
  if (workflowId !== null) {
    const { label, url } = temporalRunLink({
      workflowId,
      runId: present(event.tags["runId"]) ?? undefined,
      namespace: present(event.tags["temporalNamespace"]) ?? undefined,
    });
    links.push({ kind: "temporal", label, url });
  }

  const source =
    event.release === null ? undefined : releaseSourceLink(event.release);
  if (source !== undefined) {
    links.push({ kind: "release", label: source.label, url: source.url });
  }
  return links;
}
