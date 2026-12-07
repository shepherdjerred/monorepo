import type {
  AgentEnvelope,
  AgentMetadata,
  AgentStatus,
} from "#shared/contract.ts";

function buildIdentityFields(meta: AgentMetadata) {
  return {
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
    sessionId: meta.sessionId ?? null,
    sessionFile: meta.sessionFile ?? null,
    sessionLink: meta.sessionLink ?? null,
    brimSessionId: meta.brimSessionId ?? null,
    costProvenance: meta.costProvenance ?? null,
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
