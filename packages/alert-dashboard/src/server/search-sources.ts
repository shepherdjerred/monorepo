import type { HubFederatedSearchItem } from "@shepherdjerred/console-client";
import type { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { z } from "zod";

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
};

const TrpcDataEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }),
});

const TrackerIssueSearchResultSchema = z.array(
  z.object({
    identifier: z.string().min(1),
    title: z.string().min(1),
    team: z.object({ key: z.string().min(1) }).optional(),
    state: z.object({ name: z.string().min(1) }).optional(),
  }),
);

const TrackerForumSearchResultSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      identifier: z.string().min(1).optional(),
      kind: z.string().optional(),
      title: z.string().min(1),
      status: z.string().optional(),
    }),
  ),
});

const ErrorsIssueListSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      type: z.string().min(1).optional(),
      value: z.string().optional(),
      title: z.string().optional(),
      projectSlug: z.string().optional(),
      status: z.string().optional(),
    }),
  ),
});

const DeliverySearchResponseSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      label: z.string().min(1),
      path: z.string().startsWith("/"),
      detail: z.string().optional(),
    }),
  ),
});

const IncidentsListSchema = z.array(
  z.object({
    id: z.string().min(1),
    number: z.number().int().positive(),
    identifier: z.string().min(1),
    title: z.string().min(1),
    severity: z.string().optional(),
    status: z.string().optional(),
  }),
);

const SecurityFindingsListSchema = z.array(
  z.object({
    id: z.string().min(1),
    identifier: z.string().min(1),
    title: z.string().min(1),
    severity: z.string().optional(),
    status: z.string().optional(),
    projectSlug: z.string().min(1),
  }),
);

const itemsOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item) });

const TracesSearchSchema = itemsOf(
  z.object({
    traceId: z.string().min(1),
    rootServiceName: z.string().nullable().optional(),
    rootTraceName: z.string().nullable().optional(),
    status: z.string().optional(),
  }),
);

const AgentsDiscoverSchema = itemsOf(
  z.object({
    key: z.string().min(1),
    name: z.string().min(1),
    status: z.string().optional(),
    harness: z.string().nullable().optional(),
  }),
);

const ExperimentsListSchema = itemsOf(
  z.object({
    id: z.string().min(1),
    title: z.string().min(1),
    status: z.string().optional(),
  }),
);

export function absoluteHref(origin: string, path: string): string {
  return new URL(path, `${origin.replace(/\/+$/u, "")}/`).toString();
}

async function fetchUpstreamJson(params: {
  readonly fetchImpl: FetchLike;
  readonly url: URL;
  readonly signal: AbortSignal;
  readonly token?: string | undefined;
}): Promise<unknown> {
  const response = await params.fetchImpl(params.url, {
    method: "GET",
    headers: {
      accept: "application/json",
      ...(params.token === undefined
        ? {}
        : { authorization: `Bearer ${params.token}` }),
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
  const [issues, forum] = await Promise.all([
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
  const issueItems: HubFederatedSearchItem[] = issues
    .slice(0, PER_SOURCE_LIMIT)
    .map((issue) => {
      const teamKey = issue.team?.key ?? issue.identifier.split("-")[0] ?? "AI";
      return {
        id: `tracker:${issue.identifier}`,
        category: "Tracker",
        label: `${issue.identifier} · ${issue.title}`,
        ...(issue.state?.name === undefined
          ? {}
          : { detail: issue.state.name }),
        href: absoluteHref(
          APP_HOSTS.tracker,
          `/${encodeURIComponent(teamKey)}/issues/${encodeURIComponent(issue.identifier)}`,
        ),
        icon: "list-todo",
      };
    });
  const forumItems: HubFederatedSearchItem[] = forum.items
    .slice(0, PER_SOURCE_LIMIT)
    .map((post) => {
      const ref = post.identifier ?? post.id;
      return {
        id: `forum:${ref}`,
        category: "Forum",
        label: `${ref} · ${post.title}`,
        ...(post.kind === undefined && post.status === undefined
          ? {}
          : {
              detail: [post.kind, post.status].filter(Boolean).join(" · "),
            }),
        href: absoluteHref(
          APP_HOSTS.tracker,
          `/forum/${encodeURIComponent(ref)}`,
        ),
        icon: "list-todo",
      };
    });
  return [...issueItems, ...forumItems];
}

export async function searchErrorsSource(
  options: SourceRequestOptions,
): Promise<readonly HubFederatedSearchItem[]> {
  const data = await fetchTrpcQuery({
    fetchImpl: options.fetchImpl,
    baseUrl: options.baseUrl,
    procedure: "issues.list",
    input: { query: options.query, limit: ERRORS_LIMIT },
    schema: ErrorsIssueListSchema,
    signal: options.signal,
    token: options.token,
  });
  return data.items.slice(0, ERRORS_LIMIT).map((issue) => {
    const fallback = [issue.type, issue.value].filter(Boolean).join(": ");
    const label = issue.title ?? (fallback === "" ? issue.id : fallback);
    const detail = [issue.projectSlug, issue.status]
      .filter(Boolean)
      .join(" · ");
    return {
      id: `errors:${issue.id}`,
      category: "Errors",
      label: label === "" ? issue.id : label,
      ...(detail === "" ? {} : { detail }),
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
      ...(incident.severity === undefined && incident.status === undefined
        ? {}
        : {
            detail: [incident.severity, incident.status]
              .filter(Boolean)
              .join(" · "),
          }),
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
  return parsed.items.slice(0, PER_SOURCE_LIMIT).map((trace) => ({
    id: `trace:${trace.traceId}`,
    category: "Traces",
    label: trace.rootTraceName ?? trace.traceId.slice(0, 12),
    detail: [trace.rootServiceName, trace.status].filter(Boolean).join(" · "),
    href: absoluteHref(
      APP_HOSTS.hub,
      `/traces/${encodeURIComponent(trace.traceId)}`,
    ),
    icon: "activity",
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
  return data.items.slice(0, PER_SOURCE_LIMIT).map((agent) => ({
    id: `agent:${agent.key}`,
    category: "Agents",
    label: agent.name,
    detail: [agent.harness, agent.status].filter(Boolean).join(" · "),
    href: absoluteHref(
      APP_HOSTS.hub,
      `/agents/${encodeURIComponent(agent.key)}`,
    ),
    icon: "bot",
  }));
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
