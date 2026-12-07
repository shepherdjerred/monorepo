import {
  createOptionalAgentsRegistryClient,
  type AgentsRegistryError,
  type FetchLike,
} from "@shepherdjerred/agent-identity/client";
import type {
  AgentEnvelopeInput,
  AgentLinkInput,
} from "@shepherdjerred/agent-identity/schema";
import type { ArtifactKind } from "#shared/contract.ts";
import type { Caller } from "#application/types.ts";

const SOURCE = "artifacts";
const PLAN_PATTERN = /plan/iu;

export type PublishedArtifactEvent = {
  readonly artifactId: string;
  readonly kind: ArtifactKind;
  readonly boardSlug: string;
  readonly versionNumber: number;
  readonly title: string;
  readonly entryPath: string;
  readonly reviewUrl: string;
};

export type ArtifactsAgentsReporterOptions = {
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly onError?: ((error: AgentsRegistryError) => void) | undefined;
};

export type ArtifactsAgentsReporter = {
  readonly enabled: boolean;
  recordArtifactPublished: (
    actor: Caller,
    published: PublishedArtifactEvent,
  ) => void;
};

const noop = (): void => {
  // Disabled when AGENTS_API_URL is not configured.
};

export const NOOP_ARTIFACTS_AGENTS_REPORTER: ArtifactsAgentsReporter = {
  enabled: false,
  recordArtifactPublished: noop,
};

function hasNonEmptyText(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}

/**
 * Returns true when a published markdown artifact represents a plan: either
 * the caller's metadata carries a non-empty `plan`, or the artifact's title or
 * entryPath mentions `plan`.
 */
export function isPlanArtifact(
  actor: Pick<Caller, "metadata">,
  published: Pick<PublishedArtifactEvent, "kind" | "title" | "entryPath">,
): boolean {
  if (published.kind !== "markdown") return false;
  if (hasNonEmptyText(actor.metadata?.plan)) return true;
  return (
    PLAN_PATTERN.test(published.title) || PLAN_PATTERN.test(published.entryPath)
  );
}

function toEnvelope(actor: Caller): AgentEnvelopeInput {
  return {
    key: actor.key,
    kind: actor.kind,
    name: actor.name,
    metadata: actor.metadata ?? {},
  };
}

/**
 * Creates a best-effort reporter that pushes published artifact and plan links
 * to `packages/agents`. Returns a no-op reporter when `baseUrl` is unset.
 */
export function createArtifactsAgentsReporter(
  options: ArtifactsAgentsReporterOptions = {},
): ArtifactsAgentsReporter {
  const client = createOptionalAgentsRegistryClient({
    ...options,
    service: SOURCE,
  });
  if (client === null) return NOOP_ARTIFACTS_AGENTS_REPORTER;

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
  };
}

export function createArtifactsAgentsReporterFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  overrides: Pick<ArtifactsAgentsReporterOptions, "fetch" | "onError"> = {},
): ArtifactsAgentsReporter {
  return createArtifactsAgentsReporter({
    baseUrl: env["AGENTS_API_URL"],
    token: env["AGENTS_SERVICE_TOKEN"],
    ...overrides,
  });
}
