import {
  AgentInitiatorSchema,
  type AgentEnvelope,
  type AgentMetadata,
  type AgentStatus,
} from "#shared/contract.ts";
import type { Agent as PrismaAgentRow } from "#generated/prisma/client.ts";

function buildSessionFields(meta: AgentMetadata) {
  return {
    sessionId: meta.sessionId ?? null,
    sessionFile: meta.sessionFile ?? null,
    sessionLink: meta.sessionLink ?? null,
    brimSessionId: meta.brimSessionId ?? null,
    costProvenance: meta.costProvenance ?? null,
  };
}

function buildIdentityFields(meta: AgentMetadata) {
  return {
    initiator: meta.herdrInitiator ?? "human",
    parentKey: meta.parentKey ?? null,
    launchId: meta.launchId ?? null,
    hostname: meta.hostname ?? null,
    machineId: meta.machineId ?? null,
    platform: meta.platform ?? null,
    harness: meta.harness ?? null,
    harnessVersion: meta.harnessVersion ?? null,
    executable: meta.executable ?? null,
    model: meta.model ?? null,
    effort: meta.effort ?? null,
    ...buildSessionFields(meta),
  };
}

function buildHerdrFields(meta: AgentMetadata) {
  return {
    herdrCoreId: meta.herdrCoreId ?? null,
    hcTerminal: meta.hcTerminal ?? null,
    hcAddress: meta.hcAddress ?? null,
    herdrSpace: meta.herdrSpace ?? null,
    herdrSpaceName: meta.herdrSpaceName ?? null,
    herdrTab: meta.herdrTab ?? null,
    herdrTabName: meta.herdrTabName ?? null,
    herdrPane: meta.herdrPane ?? null,
  };
}

export function buildInitialAgentFields(options: {
  readonly envelope: AgentEnvelope;
  readonly status: AgentStatus;
  readonly terminalState: string | null;
  readonly observedAt: Date;
  readonly lastActivityAt: Date;
}) {
  const { envelope, status, observedAt } = options;
  return {
    key: envelope.key,
    kind: envelope.kind,
    name: envelope.name,
    ...buildIdentityFields(envelope.metadata),
    ...buildHerdrFields(envelope.metadata),
    status,
    terminalState: options.terminalState,
    startedAt: observedAt,
    lastHeartbeatAt: observedAt,
    lastActivityAt: options.lastActivityAt,
    endedAt: status === "ended" ? observedAt : null,
    exitReason: null,
    seenCount: 1,
  };
}

function updateSessionScalars(existing: PrismaAgentRow, meta: AgentMetadata) {
  return {
    sessionId: meta.sessionId ?? existing.sessionId,
    sessionFile: meta.sessionFile ?? existing.sessionFile,
    sessionLink: meta.sessionLink ?? existing.sessionLink,
    brimSessionId: meta.brimSessionId ?? existing.brimSessionId,
    costProvenance: meta.costProvenance ?? existing.costProvenance,
  };
}

export function updateIdentityScalars(
  existing: PrismaAgentRow,
  meta: AgentMetadata,
) {
  return {
    initiator:
      meta.herdrInitiator ?? AgentInitiatorSchema.parse(existing.initiator),
    parentKey: meta.parentKey ?? existing.parentKey,
    launchId: meta.launchId ?? existing.launchId,
    hostname: meta.hostname ?? existing.hostname,
    machineId: meta.machineId ?? existing.machineId,
    platform: meta.platform ?? existing.platform,
    harness: meta.harness ?? existing.harness,
    harnessVersion: meta.harnessVersion ?? existing.harnessVersion,
    executable: meta.executable ?? existing.executable,
    model: meta.model ?? existing.model,
    effort: meta.effort ?? existing.effort,
    ...updateSessionScalars(existing, meta),
  };
}

export function updateHerdrScalars(
  existing: PrismaAgentRow,
  meta: AgentMetadata,
) {
  return {
    herdrCoreId: meta.herdrCoreId ?? existing.herdrCoreId,
    hcTerminal: meta.hcTerminal ?? existing.hcTerminal,
    hcAddress: meta.hcAddress ?? existing.hcAddress,
    herdrSpace: meta.herdrSpace ?? existing.herdrSpace,
    herdrSpaceName: meta.herdrSpaceName ?? existing.herdrSpaceName,
    herdrTab: meta.herdrTab ?? existing.herdrTab,
    herdrTabName: meta.herdrTabName ?? existing.herdrTabName,
    herdrPane: meta.herdrPane ?? existing.herdrPane,
  };
}
