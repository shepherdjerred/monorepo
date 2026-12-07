import {
  createOptionalAgentsRegistryClient,
  type AgentsRegistryError,
  type FetchLike,
} from "@shepherdjerred/agent-identity/client";
import type {
  AgentEnvelopeInput,
  AgentLinkInput,
} from "@shepherdjerred/agent-identity/schema";
import { incidentIdentifier, type ActorInput } from "#shared/contract.ts";
import type { IncidentRecord } from "#domain/model.ts";
import { DEFAULT_PUBLIC_ORIGIN, incidentUrl } from "#server/read-model.ts";

const SOURCE = "incidents";

export type IncidentAgentRole =
  | "creator"
  | "commander"
  | "dispatcher"
  | "affected"
  | "suspect";

export type IncidentsAgentsReporterOptions = {
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly publicOrigin?: string | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly onError?: ((error: AgentsRegistryError) => void) | undefined;
};

export type IncidentsAgentsReporter = {
  readonly enabled: boolean;
  recordActor: (actor: ActorInput) => void;
  recordParticipation: (
    actor: ActorInput,
    record: IncidentRecord,
    roles: readonly IncidentAgentRole[],
  ) => void;
  recordKeyParticipation: (
    agentKey: string,
    record: IncidentRecord,
    roles: readonly IncidentAgentRole[],
  ) => void;
  recordAttachedAlerts: (
    agentKeys: readonly string[],
    record: IncidentRecord,
  ) => void;
};

const noop = (): void => {
  // Disabled when AGENTS_API_URL is not configured.
};

export const NOOP_INCIDENTS_AGENTS_REPORTER: IncidentsAgentsReporter = {
  enabled: false,
  recordActor: noop,
  recordParticipation: noop,
  recordKeyParticipation: noop,
  recordAttachedAlerts: noop,
};

function toEnvelope(actor: ActorInput): AgentEnvelopeInput {
  return {
    key: actor.key,
    kind: actor.kind,
    name: actor.name,
    metadata: actor.metadata ?? {},
  };
}

function mergeAlertLink(
  byFingerprint: Map<string, AgentLinkInput>,
  identifier: string,
  link: IncidentRecord["links"][number],
): void {
  const fingerprint = link.ref.trim();
  if (fingerprint.length === 0) return;
  const existing = byFingerprint.get(fingerprint);
  const title = link.title ?? existing?.title;
  const url = link.url ?? existing?.url;
  byFingerprint.set(fingerprint, {
    kind: "alert",
    ref: fingerprint,
    ...(title === undefined ? {} : { title }),
    ...(url === undefined ? {} : { url }),
    source: SOURCE,
    role: "via_incident",
    metadata: { incident: identifier },
  });
}

/** Collects deduplicated alert links attached to an incident via signals or explicit links. */
export function extractIncidentAlertLinks(
  record: IncidentRecord,
): AgentLinkInput[] {
  const identifier = incidentIdentifier(record.number);
  const byFingerprint = new Map<string, AgentLinkInput>();

  for (const signal of record.signals) {
    const fingerprint = signal.key.trim();
    if (signal.source === "alertmanager" && fingerprint.length > 0) {
      byFingerprint.set(fingerprint, {
        kind: "alert",
        ref: fingerprint,
        title: signal.title,
        source: SOURCE,
        role: "via_incident",
        metadata: { incident: identifier },
      });
    }
  }

  for (const link of record.links) {
    if (link.kind === "alert") mergeAlertLink(byFingerprint, identifier, link);
  }

  return [...byFingerprint.values()];
}

function buildParticipationLinks(
  record: IncidentRecord,
  roles: readonly IncidentAgentRole[],
  publicOrigin: string,
): AgentLinkInput[] {
  const identifier = incidentIdentifier(record.number);
  const url = incidentUrl(publicOrigin, record.number);
  const links: AgentLinkInput[] = [...new Set(roles)].map((role) => ({
    kind: "incident",
    ref: identifier,
    title: record.title,
    url,
    source: SOURCE,
    role,
  }));
  links.push(...extractIncidentAlertLinks(record));
  return links;
}

/**
 * Best-effort reporter that pushes Incidents agent activity and links
 * (`incident` + `alert` `via_incident`) to `packages/agents`.
 */
export function createIncidentsAgentsReporter(
  options: IncidentsAgentsReporterOptions = {},
): IncidentsAgentsReporter {
  const client = createOptionalAgentsRegistryClient({
    ...options,
    service: SOURCE,
  });
  if (client === null) return NOOP_INCIDENTS_AGENTS_REPORTER;
  const trimmedOrigin = options.publicOrigin?.trim();
  const publicOrigin =
    trimmedOrigin !== undefined && trimmedOrigin.length > 0
      ? trimmedOrigin
      : DEFAULT_PUBLIC_ORIGIN;

  const upsert = (agentKey: string, links: AgentLinkInput[]): void => {
    if (links.length === 0) return;
    void client.upsertLinks({ agentKey, links, source: SOURCE });
  };

  return {
    enabled: true,
    recordActor(actor) {
      void client.registerAgent({ agent: toEnvelope(actor), source: SOURCE });
    },
    recordParticipation(actor, record, roles) {
      const links = buildParticipationLinks(record, roles, publicOrigin);
      const push = async (): Promise<void> => {
        await client.registerAgent({
          agent: toEnvelope(actor),
          source: SOURCE,
        });
        if (links.length > 0) {
          await client.upsertLinks({
            agentKey: actor.key,
            links,
            source: SOURCE,
          });
        }
      };
      void push();
    },
    recordKeyParticipation(agentKey, record, roles) {
      upsert(agentKey, buildParticipationLinks(record, roles, publicOrigin));
    },
    recordAttachedAlerts(agentKeys, record) {
      const alertLinks = extractIncidentAlertLinks(record);
      if (alertLinks.length === 0) return;
      for (const agentKey of new Set(agentKeys)) {
        upsert(agentKey, alertLinks);
      }
    },
  };
}

export function createIncidentsAgentsReporterFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  overrides: Pick<
    IncidentsAgentsReporterOptions,
    "publicOrigin" | "fetch" | "onError"
  > = {},
): IncidentsAgentsReporter {
  return createIncidentsAgentsReporter({
    baseUrl: env["AGENTS_API_URL"],
    token: env["AGENTS_SERVICE_TOKEN"],
    ...overrides,
  });
}
