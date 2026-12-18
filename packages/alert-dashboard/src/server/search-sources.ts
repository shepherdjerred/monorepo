import type { HubFederatedSearchItem } from "@shepherdjerred/console-client/hub-search";
import { EXPERIMENTS_OPERATOR_HEADER } from "@shepherdjerred/experiments/contract";
import type { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { z } from "zod";

import {
  AgentsDiscoverSchema,
  DeliverySearchResponseSchema,
  ErrorsIssueListSchema,
  ExperimentsListSchema,
  IncidentsListSchema,
  SecurityFindingsListSchema,
  TracesSearchSchema,
  TrackerForumSearchResultSchema,
  TrackerIssueSearchResultSchema,
  TrpcDataEnvelopeSchema,
} from "./search-source-schemas.ts";

export const PER_SOURCE_LIMIT = 6;
const ERRORS_LIMIT = 8;
const DELIVERY_LIMIT = 8;

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type InternalRequestFn = (
  path: string,
  signal: AbortSignal,
) => Promise<Response>;

export type SourceRequestOptions = {
  readonly fetchImpl: FetchLike;
  readonly baseUrl: string;
  readonly query: string;
  readonly signal: AbortSignal;
  readonly token?: string | undefined;
  readonly operatorLogin?: string | undefined;
};

export function absoluteHref(origin: string, path: string): string {
  return new URL(path, `${origin.replace(/\/+$/u, "")}/`).toString();
}

function optionalDetail(
  ...parts: readonly (string | null | undefined)[]
): { readonly detail: string } | Record<string, never> {
  const joined = parts.filter(Boolean).join(" · ");
  return joined === "" ? {} : { detail: joined };
}

async function fetchUpstreamJson(params: {
  readonly fetchImpl: FetchLike;
  readonly url: URL;
  readonly signal: AbortSignal;
  readonly token?: string | undefined;
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined;
}): Promise<unknown> {
  const response = await params.fetchImpl(params.url, {
    method: "GET",
    headers: {
      accept: "application/json",
      ...(params.token === undefined
        ? {}
        : { authorization: `Bearer ${params.token}` }),
      ...params.extraHeaders,
    },
    signal: params.signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${String(response.status)}`);
  }
  return response.json();
}

async function fetchTrpcQuery<T extends z.ZodType>(options: {
  readonly fetchImpl: FetchLike;
  readonly baseUrl: string;
  readonly procedure: string;
  readonly input: unknown;
  readonly schema: T;
  readonly signal: AbortSignal;
  readonly token?: string | undefined;
}): Promise<z.infer<T>> {
  const url = new URL(
    `/trpc/${options.procedure}`,
    `${options.baseUrl.replace(/\/+$/u, "")}/`,
  );
  url.searchParams.set("input", JSON.stringify(options.input));
  const json = await fetchUpstreamJson({
    fetchImpl: options.fetchImpl,
    url,
    signal: options.signal,
    token: options.token,
  });
  const envelope = TrpcDataEnvelopeSchema.parse(json);
  return options.schema.parse(envelope.result.data);
}

async function fetchInternalTrpc<T extends z.ZodType>(params: {
  readonly internalRequest: InternalRequestFn;
  readonly path: string;
  readonly schema: T;
  readonly signal: AbortSignal;
}): Promise<z.infer<T> | null> {
  const response = await params.internalRequest(params.path, params.signal);
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${String(response.status)}`);
  }
  const envelope = TrpcDataEnvelopeSchema.parse(await response.json());
  return params.schema.parse(envelope.result.data);
}

export async function searchTrackerSource(
  options: SourceRequestOptions,
): Promise<readonly HubFederatedSearchItem[]> {
  const [issuesResult, forumResult] = await Promise.allSettled([
    fetchTrpcQuery({
      fetchImpl: options.fetchImpl,
      baseUrl: options.baseUrl,
      procedure: "search.query",
      input: { query: options.query, includeArchived: false },
      schema: TrackerIssueSearchResultSchema,
      signal: options.signal,
    }),
    fetchTrpcQuery({
      fetchImpl: options.fetchImpl,
      baseUrl: options.baseUrl,
      procedure: "forum.search",
      input: { query: options.query, state: "all", limit: PER_SOURCE_LIMIT },
      schema: TrackerForumSearchResultSchema,
      signal: options.signal,
    }),
  ]);
  if (issuesResult.status === "rejected" && forumResult.status === "rejected") {
    throw issuesResult.reason;
  }
  const issueItems: HubFederatedSearchItem[] =
    issuesResult.status === "fulfilled"
      ? issuesResult.value.items.slice(0, PER_SOURCE_LIMIT).map((issue) => {
          const teamKey =
            issue.team?.key ?? issue.identifier.split("-")[0] ?? "AI";
          return {
            id: `tracker:${issue.identifier}`,
            category: "Tracker",
            label: `${issue.identifier} · ${issue.title}`,
            ...optionalDetail(issue.state?.name),
            href: absoluteHref(
              APP_HOSTS.tracker,
              `/${encodeURIComponent(teamKey)}/issues/${encodeURIComponent(issue.identifier)}`,
            ),
            icon: "list-todo",
          };
        })
      : [];
  const forumItems: HubFederatedSearchItem[] =
    forumResult.status === "fulfilled"
      ? forumResult.value.items.slice(0, PER_SOURCE_LIMIT).map((post) => {
          const ref = post.identifier ?? post.id;
          return {
            id: `forum:${ref}`,
            category: "Forum",
            label: `${ref} · ${post.title}`,
            ...optionalDetail(post.kind, post.status),
            href: absoluteHref(
              APP_HOSTS.tracker,
              `/forum/${encodeURIComponent(ref)}`,
            ),
            icon: "list-todo",
          };
        })
      : [];
  return [...issueItems, ...forumItems];
}

export async function searchErrorsSource(
  options: SourceRequestOptions,
): Promise<readonly HubFederatedSearchItem[]> {
  const data = await fetchTrpcQuery({
    fetchImpl: options.fetchImpl,
    baseUrl: options.baseUrl,
    procedure: "issues.list",
    input: { q: options.query, limit: ERRORS_LIMIT },
    schema: ErrorsIssueListSchema,
    signal: options.signal,
    token: options.token,
  });
  return data.items.slice(0, ERRORS_LIMIT).map((issue) => {
    const fallback = [issue.type, issue.value].filter(Boolean).join(": ");
    const label = issue.title ?? (fallback === "" ? issue.id : fallback);
    return {
      id: `errors:${issue.id}`,
      category: "Errors",
      label: label === "" ? issue.id : label,
      ...optionalDetail(issue.projectSlug, issue.status),
      href: absoluteHref(
        APP_HOSTS.errors,
        `/issues/${encodeURIComponent(issue.id)}`,
      ),
      icon: "alert-octagon",
    };
  });
}

export async function searchDeliverySource(
  options: SourceRequestOptions,
): Promise<readonly HubFederatedSearchItem[]> {
  const url = new URL(
    "/api/v1/search",
    `${options.baseUrl.replace(/\/+$/u, "")}/`,
  );
  url.searchParams.set("q", options.query);
  url.searchParams.set("limit", String(DELIVERY_LIMIT));
  const json = await fetchUpstreamJson({
    fetchImpl: options.fetchImpl,
    url,
    signal: options.signal,
    token: options.token,
  });
  const parsed = DeliverySearchResponseSchema.parse(json);
  return parsed.items.map((item) => ({
    id: `delivery:${item.id}`,
    category: "Deployments",
    label: item.label,
    ...(item.detail === undefined ? {} : { detail: item.detail }),
    href: absoluteHref(APP_HOSTS.delivery, item.path),
    icon: "rocket",
  }));
}

export async function searchInternalIncidents(
  internalRequest: InternalRequestFn,
  query: string,
  signal: AbortSignal,
): Promise<readonly HubFederatedSearchItem[]> {
  const input = encodeURIComponent(
    JSON.stringify({ state: "all", limit: 100 }),
  );
  const incidents = await fetchInternalTrpc({
    internalRequest,
    path: `/api/incidents/trpc/list?input=${input}`,
    schema: IncidentsListSchema,
    signal,
  });
  if (incidents === null) return [];
  const needle = query.toLowerCase();
  return incidents
    .filter(
      (incident) =>
        incident.identifier.toLowerCase().includes(needle) ||
        incident.title.toLowerCase().includes(needle),
    )
    .slice(0, PER_SOURCE_LIMIT)
    .map((incident) => ({
      id: `incident:${incident.identifier}`,
      category: "Incidents",
      label: `${incident.identifier} · ${incident.title}`,
      ...optionalDetail(incident.severity, incident.status),
      href: absoluteHref(APP_HOSTS.hub, `/incidents/${incident.identifier}`),
      icon: "bell-ring",
    }));
}

export async function searchInternalSecurity(
  internalRequest: InternalRequestFn,
  query: string,
  signal: AbortSignal,
): Promise<readonly HubFederatedSearchItem[]> {
  const input = encodeURIComponent(
    JSON.stringify({ search: query, limit: PER_SOURCE_LIMIT }),
  );
  const findings = await fetchInternalTrpc({
    internalRequest,
    path: `/api/security/trpc/listFindings?input=${input}`,
    schema: SecurityFindingsListSchema,
    signal,
  });
  if (findings === null) return [];
  return findings.slice(0, PER_SOURCE_LIMIT).map((finding) => ({
    id: `security:${finding.identifier}`,
    category: "Security",
    label: `${finding.identifier} · ${finding.title}`,
    detail: [finding.severity, finding.status, finding.projectSlug]
      .filter(Boolean)
      .join(" · "),
    href: absoluteHref(
      APP_HOSTS.hub,
      `/security/${encodeURIComponent(finding.projectSlug)}/findings/${encodeURIComponent(finding.identifier)}`,
    ),
    icon: "shield",
  }));
}

export async function searchInternalTraces(
  internalRequest: InternalRequestFn,
  query: string,
  signal: AbortSignal,
): Promise<readonly HubFederatedSearchItem[]> {
  const response = await internalRequest(
    `/api/traces/search?q=${encodeURIComponent(query)}&limit=${String(PER_SOURCE_LIMIT)}`,
    signal,
  );
  if (response.status === 404) {
    await response.body?.cancel();
    return [];
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${String(response.status)}`);
  }
  const parsed = TracesSearchSchema.parse(await response.json());
  return parsed.items.slice(0, PER_SOURCE_LIMIT).map((trace) => {
    const label =
      trace.rootSpanName ?? trace.rootTraceName ?? trace.traceId.slice(0, 12);
    const serviceName = trace.service ?? trace.rootServiceName;
    const statusLabel =
      trace.status ??
      (trace.errorCount !== undefined && trace.errorCount > 0
        ? "error"
        : undefined);
    return {
      id: `trace:${trace.traceId}`,
      category: "Traces",
      label,
      ...optionalDetail(serviceName, statusLabel),
      href: absoluteHref(
        APP_HOSTS.hub,
        `/traces/${encodeURIComponent(trace.traceId)}`,
      ),
      icon: "activity",
    };
  });
}

export async function searchAgentsSource(
  options: SourceRequestOptions,
): Promise<readonly HubFederatedSearchItem[]> {
  const data = await fetchTrpcQuery({
    fetchImpl: options.fetchImpl,
    baseUrl: options.baseUrl,
    procedure: "agents.discover",
    input: {
      query: options.query,
      includeTranscripts: false,
      limit: PER_SOURCE_LIMIT,
    },
    schema: AgentsDiscoverSchema,
    signal: options.signal,
    token: options.token,
  });
  return data.hits.slice(0, PER_SOURCE_LIMIT).map((hit) => {
    const fallbackPath =
      hit.agentKey === null || hit.agentKey === undefined
        ? "/agents"
        : `/agents/${encodeURIComponent(hit.agentKey)}`;
    const href =
      hit.url?.startsWith("http") === true
        ? hit.url
        : absoluteHref(APP_HOSTS.hub, hit.url ?? fallbackPath);
    return {
      id: `agent:${hit.kind}:${hit.id}`,
      category: "Agents",
      label: hit.title,
      ...optionalDetail(hit.kind, hit.subtitle),
      href,
      icon: "bot",
    };
  });
}

export async function searchExperimentsSource(
  options: SourceRequestOptions,
): Promise<readonly HubFederatedSearchItem[]> {
  const url = new URL(
    "/api/v1/experiments",
    `${options.baseUrl.replace(/\/+$/u, "")}/`,
  );
  url.searchParams.set("q", options.query);
  const json = await fetchUpstreamJson({
    fetchImpl: options.fetchImpl,
    url,
    signal: options.signal,
    token: options.token,
    ...(options.operatorLogin === undefined
      ? {}
      : {
          extraHeaders: {
            [EXPERIMENTS_OPERATOR_HEADER]: options.operatorLogin,
          },
        }),
  });
  const parsed = ExperimentsListSchema.parse(json);
  return parsed.items.slice(0, PER_SOURCE_LIMIT).map((exp) => ({
    id: `experiment:${exp.id}`,
    category: "Experiments",
    label: exp.title,
    ...(exp.status === undefined ? {} : { detail: exp.status }),
    href: absoluteHref(
      APP_HOSTS.hub,
      `/experiments/${encodeURIComponent(exp.id)}`,
    ),
    icon: "flask-conical",
  }));
}

export function searchCatalogServices(
  services: ServiceIndex,
  query: string,
): readonly HubFederatedSearchItem[] {
  const needle = query.toLowerCase();
  return services.services
    .filter(
      (service) =>
        service.id.toLowerCase().includes(needle) ||
        service.title.toLowerCase().includes(needle) ||
        service.namespaces.some((ns) => ns.toLowerCase().includes(needle)) ||
        (service.package?.toLowerCase().includes(needle) ?? false),
    )
    .slice(0, PER_SOURCE_LIMIT)
    .map((service) => ({
      id: `service:${service.id}`,
      category: "Services",
      label: service.title,
      detail: `${service.id} · ${service.kind}`,
      href: absoluteHref(
        APP_HOSTS.hub,
        `/services/${encodeURIComponent(service.id)}`,
      ),
      icon: "house",
    }));
}
