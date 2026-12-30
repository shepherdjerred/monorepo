import { z } from "zod";
import {
  FindingMentionsResultSchema,
  type FindingMentionsResult,
} from "#shared/finding-ref.ts";

const DEFAULT_TIMEOUT_MS = 2500;

const UpstreamResponseSchema = z.object({
  items: FindingMentionsResultSchema.shape.items,
  sources: FindingMentionsResultSchema.shape.sources.default([]),
});

type MentionItem = FindingMentionsResult["items"][number];
type MentionSource = FindingMentionsResult["sources"][number];

export type FetchFindingMentions = (
  findingIdentifier: string,
  limit: number,
) => Promise<FindingMentionsResult>;

export type MentionsFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

type FindingMentionsFetcherConfig = {
  readonly trackerApiUrl?: string | undefined;
  readonly incidentsApiUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetchImpl?: MentionsFetch | undefined;
};

type UpstreamEndpoint = {
  readonly source: "tracker" | "incidents";
  readonly pathname: "/api/mentions" | "/mentions";
  readonly baseUrl: string;
};

function trimBaseUrl(raw: string): string {
  return new URL(raw).toString().replace(/\/+$/u, "");
}

function configuredEndpoints(
  config: FindingMentionsFetcherConfig,
): readonly UpstreamEndpoint[] {
  const endpoints: UpstreamEndpoint[] = [];
  const tracker = config.trackerApiUrl?.trim();
  if (tracker !== undefined && tracker !== "") {
    endpoints.push({
      source: "tracker",
      pathname: "/api/mentions",
      baseUrl: trimBaseUrl(tracker),
    });
  }
  const incidents = config.incidentsApiUrl?.trim();
  if (incidents !== undefined && incidents !== "") {
    endpoints.push({
      source: "incidents",
      pathname: "/mentions",
      baseUrl: trimBaseUrl(incidents),
    });
  }
  return endpoints;
}

function buildMentionUrl(
  endpoint: UpstreamEndpoint,
  findingIdentifier: string,
  limit: number,
): string {
  const query = new URLSearchParams({
    ref: findingIdentifier,
    limit: String(limit),
    localOnly: "1",
  });
  return `${endpoint.baseUrl}${endpoint.pathname}?${query.toString()}`;
}

async function fetchEndpointMentions(params: {
  readonly endpoint: UpstreamEndpoint;
  readonly findingIdentifier: string;
  readonly limit: number;
  readonly timeoutMs: number;
  readonly fetchImpl: MentionsFetch;
}): Promise<{
  readonly items: readonly MentionItem[];
  readonly sources: readonly MentionSource[];
}> {
  const { endpoint, findingIdentifier, limit, timeoutMs, fetchImpl } = params;
  const controller = new AbortController();
  const timeoutMessage = `Timed out after ${String(timeoutMs)}ms`;
  const timer = setTimeout(() => {
    controller.abort(new Error(timeoutMessage));
  }, timeoutMs);
  const onAbort = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => {
        reject(new Error(timeoutMessage));
      },
      { once: true },
    );
  });

  try {
    const res = await Promise.race([
      fetchImpl(buildMentionUrl(endpoint, findingIdentifier, limit), {
        headers: { accept: "application/json" },
        signal: controller.signal,
      }),
      onAbort,
    ]);
    if (!res.ok) {
      return {
        items: [],
        sources: [
          {
            source: endpoint.source,
            status: "unavailable",
            error: `HTTP ${String(res.status)}`,
          },
        ],
      };
    }
    const raw: unknown = await Promise.race([res.json(), onAbort]);
    const parsed = UpstreamResponseSchema.parse(raw);
    const sources: readonly MentionSource[] =
      parsed.sources.length > 0
        ? parsed.sources
        : [{ source: endpoint.source, status: "ok" }];
    return { items: parsed.items, sources };
  } catch (error: unknown) {
    const reason = controller.signal.aborted
      ? timeoutMessage
      : error instanceof Error && error.message !== ""
        ? error.message
        : "Unavailable";
    return {
      items: [],
      sources: [
        { source: endpoint.source, status: "unavailable", error: reason },
      ],
    };
  } finally {
    clearTimeout(timer);
  }
}

function mergeMentionItems(
  batches: readonly (readonly MentionItem[])[],
  limit: number,
): MentionItem[] {
  const byKey = new Map<string, MentionItem>();
  for (const batch of batches) {
    for (const item of batch) {
      const key = `${item.kind}:${item.identifier}`;
      const existing = byKey.get(key);
      if (existing === undefined) {
        byKey.set(key, item);
      } else {
        byKey.set(key, {
          ...existing,
          reasons: [...new Set([...existing.reasons, ...item.reasons])],
          snippet: existing.snippet ?? item.snippet,
          updatedAt:
            existing.updatedAt >= item.updatedAt
              ? existing.updatedAt
              : item.updatedAt,
        });
      }
    }
  }
  return [...byKey.values()]
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, limit);
}

export function createFindingMentionsFetcher(
  config: FindingMentionsFetcherConfig,
): FetchFindingMentions {
  const endpoints = configuredEndpoints(config);
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;

  return async (findingIdentifier, limit) => {
    const outcomes = await Promise.all(
      endpoints.map((endpoint) =>
        fetchEndpointMentions({
          endpoint,
          findingIdentifier,
          limit,
          timeoutMs,
          fetchImpl,
        }),
      ),
    );
    return {
      ref: findingIdentifier,
      items: mergeMentionItems(
        outcomes.map((outcome) => outcome.items),
        limit,
      ),
      sources: outcomes.flatMap((outcome) => outcome.sources),
    };
  };
}
