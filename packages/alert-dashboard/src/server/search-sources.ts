import type { HubFederatedSearchItem } from "@shepherdjerred/console-client/hub-search";
import { EXPERIMENTS_OPERATOR_HEADER } from "@shepherdjerred/experiments/contract";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { z } from "zod";

import {
  AgentsDiscoverSchema,
  DeliverySearchResponseSchema,
  ErrorsIssueListSchema,
  ExperimentsListSchema,
  IncidentSummaryItemSchema,
  IncidentsListSchema,
  TrackerForumSearchResultSchema,
  TrackerIssueSearchResultSchema,
  TrpcDataEnvelopeSchema,
} from "./search-source-schemas.ts";

export const PER_SOURCE_LIMIT = 6;
const ERRORS_LIMIT = 8;
const DELIVERY_LIMIT = 8;
const INCIDENTS_LIST_LIMIT = 200;

const EXACT_INCIDENT_REF_RE = /^INC-\d+$/iu;

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type InternalRequestFn = (
  path: string,
  signal: AbortSignal,
  headers?: Readonly<Record<string, string>>,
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

export async function fetchInternalTrpc<T extends z.ZodType>(params: {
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
          return {
            id: `tracker:${issue.identifier}`,
            category: "Tracker",
            label: `${issue.identifier} · ${issue.title}`,
            ...optionalDetail(issue.state?.name),
            href: absoluteHref(
              APP_HOSTS.tracker,
              `/issues/${encodeURIComponent(issue.identifier)}`,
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

type IncidentSummaryItem = z.infer<typeof IncidentSummaryItemSchema>;

function matchesIncident(
  incident: IncidentSummaryItem,
  needle: string,
): boolean {
  return (
    incident.identifier.toLowerCase().includes(needle) ||
    incident.title.toLowerCase().includes(needle) ||
    (incident.systems?.some((sys) => sys.toLowerCase().includes(needle)) ??
      false)
  );
}

export async function searchInternalIncidents(
  internalRequest: InternalRequestFn,
  query: string,
  signal: AbortSignal,
): Promise<readonly HubFederatedSearchItem[]> {
  const trimmed = query.trim();
  const exactRef = EXACT_INCIDENT_REF_RE.test(trimmed)
    ? trimmed.toUpperCase()
    : null;
  const directPromise =
    exactRef === null
      ? Promise.resolve(null)
      : fetchInternalTrpc({
          internalRequest,
          path: `/api/incidents/trpc/byRef?input=${encodeURIComponent(JSON.stringify({ ref: exactRef }))}`,
          schema: IncidentSummaryItemSchema,
          signal,
        });
  const listPromise = fetchInternalTrpc({
    internalRequest,
    path: `/api/incidents/trpc/list?input=${encodeURIComponent(JSON.stringify({ state: "all", limit: INCIDENTS_LIST_LIMIT }))}`,
    schema: IncidentsListSchema,
    signal,
  });
  const [directResult, listResult] = await Promise.allSettled([
    directPromise,
    listPromise,
  ]);
  const directHit =
    directResult.status === "fulfilled" ? directResult.value : null;
  if (directHit === null && listResult.status === "rejected") {
    throw listResult.reason;
  }
  const needle = trimmed.toLowerCase();
  const listItems =
    listResult.status === "fulfilled" && listResult.value !== null
      ? listResult.value.filter(
          (i) =>
            i.identifier !== directHit?.identifier &&
            matchesIncident(i, needle),
        )
      : [];
  const merged = directHit === null ? listItems : [directHit, ...listItems];
  return merged.slice(0, PER_SOURCE_LIMIT).map((i) => ({
    id: `incident:${i.identifier}`,
    category: "Incidents",
    label: `${i.identifier} · ${i.title}`,
    ...optionalDetail(i.severity, i.status),
    href: absoluteHref(APP_HOSTS.hub, `/incidents/${i.identifier}`),
    icon: "bell-ring",
  }));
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
