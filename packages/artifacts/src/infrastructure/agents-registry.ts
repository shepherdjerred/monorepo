import {
  AgentsRegistryError,
  createOptionalAgentsRegistryClient,
  executeTrpcCall,
  type FetchLike,
} from "@shepherdjerred/agent-identity/client";
import {
  ListAgentsInputSchema,
  ListAgentsOutputSchema,
} from "@shepherdjerred/agent-identity/registry-contract";
import type {
  AgentEnvelopeInput,
  AgentLinkInput,
  AgentMetadata,
} from "@shepherdjerred/agent-identity/schema";
import type { ArtifactKind } from "#shared/contract.ts";

type ArtifactPublisher = {
  readonly key: string;
  readonly kind: "human" | "agent" | "runner";
  readonly name: string;
  readonly metadata?: AgentMetadata | undefined;
};

const SOURCE = "artifacts";
const PLAN_PATTERN = /plan/iu;
const DEFAULT_AGENTS_PUBLIC_URL = "https://agents.tailnet-1a49.ts.net";
const DEFAULT_LOOKUP_CACHE_TTL_MS = 15_000;
const LOOKUP_FAILURE_TTL_MS = 5000;
const LOOKUP_TIMEOUT_MS = 2500;
const LOOKUP_LIMIT = 200;

export type PublishedArtifactEvent = {
  readonly artifactId: string;
  readonly kind: ArtifactKind;
  readonly boardSlug: string;
  readonly versionNumber: number;
  readonly title: string;
  readonly entryPath: string;
  readonly reviewUrl: string;
};

export type AgentLookupInfo = {
  readonly key: string;
  readonly status: string;
  readonly device: string | null;
  readonly harness: string | null;
  readonly agentUrl: string;
};

export type ArtifactsAgentsReporterOptions = {
  readonly baseUrl?: string | undefined;
  readonly publicUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly onError?: ((error: AgentsRegistryError) => void) | undefined;
  readonly cacheTtlMs?: number | undefined;
  readonly now?: (() => number) | undefined;
};

export type ArtifactsAgentsReporter = {
  readonly enabled: boolean;
  recordArtifactPublished: (
    actor: ArtifactPublisher,
    published: PublishedArtifactEvent,
  ) => void;
  lookupAgents: (
    keys: readonly string[],
  ) => Promise<ReadonlyMap<string, AgentLookupInfo>>;
};

const EMPTY_AGENT_LOOKUP: ReadonlyMap<string, AgentLookupInfo> = new Map();

const noop = (): void => {
  // Disabled when AGENTS_API_URL is not configured.
};

export const NOOP_ARTIFACTS_AGENTS_REPORTER: ArtifactsAgentsReporter = {
  enabled: false,
  recordArtifactPublished: noop,
  lookupAgents: () => Promise.resolve(EMPTY_AGENT_LOOKUP),
};

function hasNonEmptyText(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}

function trimNonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizePublicUrl(value: string | undefined): string {
  const candidate = trimNonEmpty(value);
  if (candidate === undefined) return DEFAULT_AGENTS_PUBLIC_URL;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString().replace(/\/+$/u, "");
    }
  } catch {
    // Fall back to canonical tailnet URL if env value is malformed.
  }
  return DEFAULT_AGENTS_PUBLIC_URL;
}

export function buildAgentUrl(
  key: string,
  publicUrl = DEFAULT_AGENTS_PUBLIC_URL,
): string {
  return `${normalizePublicUrl(publicUrl)}/?agent=${encodeURIComponent(key)}`;
}

/**
 * Returns true when a published markdown artifact represents a plan: either
 * the caller's metadata carries a non-empty `plan`, or the artifact's title or
 * entryPath mentions `plan`.
 */
export function isPlanArtifact(
  actor: Pick<ArtifactPublisher, "metadata">,
  published: Pick<PublishedArtifactEvent, "kind" | "title" | "entryPath">,
): boolean {
  if (published.kind !== "markdown") return false;
  if (hasNonEmptyText(actor.metadata?.plan)) return true;
  return (
    PLAN_PATTERN.test(published.title) || PLAN_PATTERN.test(published.entryPath)
  );
}

function toEnvelope(actor: ArtifactPublisher): AgentEnvelopeInput {
  return {
    key: actor.key,
    kind: actor.kind,
    name: actor.name,
    metadata: actor.metadata ?? {},
  };
}

function defaultLookupError(error: AgentsRegistryError): void {
  console.warn(
    JSON.stringify({
      message: "agents_registry_lookup_failed",
      service: SOURCE,
      procedure: error.procedure,
      code: error.code,
      status: error.status,
      error: error.message,
    }),
  );
}

/**
 * Creates a best-effort reporter that pushes published artifact and plan links
 * to `packages/agents`, and looks up live agent status/device metadata with a
 * short TTL cache. Returns a no-op reporter when `baseUrl` is unset.
 */
export function createArtifactsAgentsReporter(
  options: ArtifactsAgentsReporterOptions = {},
): ArtifactsAgentsReporter {
  const client = createOptionalAgentsRegistryClient({
    ...options,
    service: SOURCE,
  });
  if (client === null) return NOOP_ARTIFACTS_AGENTS_REPORTER;

  const publicUrl = normalizePublicUrl(
    options.publicUrl ?? Bun.env["AGENTS_PUBLIC_URL"],
  );
  const token = trimNonEmpty(options.token);
  const doFetch: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const cacheTtlMs = Math.max(
    0,
    options.cacheTtlMs ?? DEFAULT_LOOKUP_CACHE_TTL_MS,
  );
  const now = options.now ?? (() => Date.now());
  const reportLookupError = options.onError ?? defaultLookupError;

  let cache: {
    readonly byKey: ReadonlyMap<string, AgentLookupInfo>;
    readonly expiresAt: number;
  } | null = null;
  let inFlight: Promise<ReadonlyMap<string, AgentLookupInfo>> | null = null;

  const loadSnapshot = async (): Promise<
    ReadonlyMap<string, AgentLookupInfo>
  > => {
    const procedure = "agents.list";
    const baseProcedureUrl = `${client.baseUrl}${client.trpcPath}/${procedure}`;
    try {
      const output = await executeTrpcCall({
        doFetch,
        baseProcedureUrl,
        method: "GET",
        procedure,
        token,
        timeoutMs: LOOKUP_TIMEOUT_MS,
        signal: undefined,
        identity: undefined,
        inputSchema: ListAgentsInputSchema,
        outputSchema: ListAgentsOutputSchema,
        rawInput: { limit: LOOKUP_LIMIT },
      });
      const byKey = new Map<string, AgentLookupInfo>();
      for (const item of output.items) {
        byKey.set(item.key, {
          key: item.key,
          status: item.status,
          device: item.machineId ?? item.hostname ?? null,
          harness: item.harness ?? null,
          agentUrl: buildAgentUrl(item.key, publicUrl),
        });
      }
      cache = { byKey, expiresAt: now() + cacheTtlMs };
      return byKey;
    } catch (error) {
      const registryError =
        error instanceof AgentsRegistryError
          ? error
          : new AgentsRegistryError(
              "network",
              error instanceof Error ? error.message : String(error),
              { procedure, url: baseProcedureUrl, cause: error },
            );
      try {
        reportLookupError(registryError);
      } catch {
        // Best-effort error hooks must never fail the caller.
      }
      const fallback = cache?.byKey ?? EMPTY_AGENT_LOOKUP;
      cache = {
        byKey: fallback,
        expiresAt: now() + Math.min(cacheTtlMs, LOOKUP_FAILURE_TTL_MS),
      };
      return fallback;
    }
  };

  return {
    enabled: true,
    recordArtifactPublished(actor, published) {
      const metadata = {
        kind: published.kind,
        boardSlug: published.boardSlug,
        versionNumber: published.versionNumber,
      };
      const links: AgentLinkInput[] = [
        {
          kind: "artifact",
          ref: published.artifactId,
          title: published.title,
          url: published.reviewUrl,
          source: SOURCE,
          role: "publisher",
          metadata,
        },
      ];
      if (isPlanArtifact(actor, published)) {
        links.push({
          kind: "plan",
          ref: published.artifactId,
          title: published.title,
          url: published.reviewUrl,
          source: SOURCE,
          role: "author",
          metadata,
        });
      }
      const push = async (): Promise<void> => {
        await client.registerAgent({
          agent: toEnvelope(actor),
          source: SOURCE,
        });
        await client.upsertLinks({
          agentKey: actor.key,
          links,
          source: SOURCE,
        });
      };
      void push();
    },

    async lookupAgents(keys) {
      if (keys.length === 0) return EMPTY_AGENT_LOOKUP;
      let byKey: ReadonlyMap<string, AgentLookupInfo>;
      if (cache !== null && now() < cache.expiresAt) {
        byKey = cache.byKey;
      } else {
        if (inFlight === null) {
          const run = async (): Promise<
            ReadonlyMap<string, AgentLookupInfo>
          > => {
            try {
              return await loadSnapshot();
            } finally {
              inFlight = null;
            }
          };
          inFlight = run();
        }
        byKey = await inFlight;
      }
      const result = new Map<string, AgentLookupInfo>();
      for (const key of keys) {
        const match = byKey.get(key);
        if (match !== undefined) result.set(key, match);
      }
      return result;
    },
  };
}

export function createArtifactsAgentsReporterFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  overrides: Pick<
    ArtifactsAgentsReporterOptions,
    "fetch" | "onError" | "cacheTtlMs" | "now"
  > = {},
): ArtifactsAgentsReporter {
  return createArtifactsAgentsReporter({
    baseUrl: env["AGENTS_API_URL"],
    publicUrl: env["AGENTS_PUBLIC_URL"],
    token: env["AGENTS_SERVICE_TOKEN"],
    ...overrides,
  });
}
