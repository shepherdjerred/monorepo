import { z } from "zod";
import type { FetchLike } from "#infrastructure/fetch.ts";
import {
  IssueMentionItemSchema,
  MentionSourceStatusSchema,
  type IssueMentionItem,
  type IssueMentionsResponse,
  type MentionSourceStatus,
} from "#shared/mentions-contract.ts";

const DEFAULT_MENTIONS_TIMEOUT_MS = 2500;

const UpstreamMentionsPayloadSchema = z.object({
  items: z.array(IssueMentionItemSchema),
  sources: z.array(MentionSourceStatusSchema).default([]),
});

export type FetchIssueMentions = (
  ref: string,
  limit: number,
) => Promise<IssueMentionsResponse>;

type MentionsClientOptions = {
  readonly trackerApiUrl?: string | undefined;
  readonly incidentsApiUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetchFn?: FetchLike | undefined;
};

type MentionSourceSpec = {
  readonly name: string;
  readonly buildUrl: (ref: string, limit: number) => string;
};

function stripTrailingSlash(url: string): string {
  return new URL(url).toString().replace(/\/+$/u, "");
}

function buildSourceSpecs(
  options: MentionsClientOptions,
): readonly MentionSourceSpec[] {
  const specs: MentionSourceSpec[] = [];
  if (
    options.trackerApiUrl !== undefined &&
    options.trackerApiUrl.trim() !== ""
  ) {
    const base = stripTrailingSlash(options.trackerApiUrl);
    specs.push({
      name: "tracker",
      buildUrl: (ref, limit) => {
        const params = new URLSearchParams({
          ref,
          limit: String(limit),
          localOnly: "1",
        });
        return `${base}/api/mentions?${params.toString()}`;
      },
    });
  }
  if (
    options.incidentsApiUrl !== undefined &&
    options.incidentsApiUrl.trim() !== ""
  ) {
    const base = stripTrailingSlash(options.incidentsApiUrl);
    specs.push({
      name: "incidents",
      buildUrl: (ref, limit) => {
        const params = new URLSearchParams({
          ref,
          limit: String(limit),
          localOnly: "1",
        });
        return `${base}/mentions?${params.toString()}`;
      },
    });
  }
  return specs;
}

async function querySource(
  spec: MentionSourceSpec,
  query: { readonly ref: string; readonly limit: number },
  runtime: { readonly timeoutMs: number; readonly fetchFn: FetchLike },
): Promise<{
  readonly items: readonly IssueMentionItem[];
  readonly sources: readonly MentionSourceStatus[];
}> {
  const { timeoutMs, fetchFn } = runtime;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => {
        reject(new Error(`Timed out after ${String(timeoutMs)}ms`));
      },
      { once: true },
    );
  });
  try {
    const response = await Promise.race([
      fetchFn(spec.buildUrl(query.ref, query.limit), {
        headers: { accept: "application/json" },
        signal: controller.signal,
      }),
      aborted,
    ]);
    if (!response.ok) {
      throw new Error(`HTTP ${String(response.status)} from ${spec.name}`);
    }
    const payload: unknown = await Promise.race([response.json(), aborted]);
    const parsed = UpstreamMentionsPayloadSchema.parse(payload);
    return {
      items: parsed.items,
      sources:
        parsed.sources.length > 0
          ? parsed.sources
          : [{ source: spec.name, status: "ok" }],
    };
  } catch (error: unknown) {
    const message = controller.signal.aborted
      ? `Timed out after ${String(timeoutMs)}ms`
      : error instanceof Error && error.message !== ""
        ? error.message
        : "Source unavailable";
    return {
      items: [],
      sources: [{ source: spec.name, status: "unavailable", error: message }],
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createMentionsClient(
  options: MentionsClientOptions,
): FetchIssueMentions {
  const specs = buildSourceSpecs(options);
  const timeoutMs = options.timeoutMs ?? DEFAULT_MENTIONS_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  return async (ref, limit) => {
    const settled = await Promise.all(
      specs.map((spec) =>
        querySource(spec, { ref, limit }, { timeoutMs, fetchFn }),
      ),
    );
    const merged = new Map<string, IssueMentionItem>();
    for (const entry of settled) {
      for (const item of entry.items) {
        const key = `${item.kind}:${item.identifier}`;
        const prior = merged.get(key);
        if (prior === undefined) {
          merged.set(key, item);
          continue;
        }
        merged.set(key, {
          ...prior,
          reasons: [...new Set([...prior.reasons, ...item.reasons])],
          snippet: prior.snippet ?? item.snippet,
          updatedAt:
            prior.updatedAt >= item.updatedAt
              ? prior.updatedAt
              : item.updatedAt,
        });
      }
    }
    return {
      ref,
      items: [...merged.values()]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, limit),
      sources: settled.flatMap((entry) => entry.sources),
    };
  };
}
