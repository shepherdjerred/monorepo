import type {
  AgentRecord,
  RegisterAgentExpandedInput,
  RegisterAgentOutput,
} from "@shepherdjerred/agent-identity/registry-contract";

const DEFAULT_TIMESTAMP = "2026-12-06T00:00:00.000Z";

export function makeMockAgentRecord(
  overrides: Partial<AgentRecord> = {},
): AgentRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    key: "claude-code:sess-1",
    kind: "agent",
    name: "claude-code",
    initiator: "human",
    parentKey: null,
    launchId: null,
    hostname: null,
    machineId: null,
    platform: null,
    harness: null,
    harnessVersion: null,
    executable: null,
    model: null,
    effort: null,
    sessionId: null,
    sessionFile: null,
    sessionLink: null,
    brimSessionId: null,
    costProvenance: null,
    herdrCoreId: null,
    hcTerminal: null,
    hcAddress: null,
    herdrSpace: null,
    herdrSpaceName: null,
    herdrTab: null,
    herdrTabName: null,
    herdrPane: null,
    status: "active",
    terminalState: null,
    startedAt: DEFAULT_TIMESTAMP,
    lastHeartbeatAt: DEFAULT_TIMESTAMP,
    lastActivityAt: DEFAULT_TIMESTAMP,
    endedAt: null,
    exitReason: null,
    seenCount: 1,
    firstMetadata: {},
    metadata: {},
    createdAt: DEFAULT_TIMESTAMP,
    updatedAt: DEFAULT_TIMESTAMP,
    ...overrides,
  };
}

export function makeMockRegisterOutput(
  input: RegisterAgentExpandedInput,
  overrides: Partial<AgentRecord> = {},
  linksUpserted = 0,
): RegisterAgentOutput {
  return {
    agent: makeMockAgentRecord({
      key: input.agent.key,
      kind: input.agent.kind,
      name: input.agent.name,
      ...overrides,
    }),
    created: true,
    snapshotRecorded: true,
    linksUpserted,
  };
}
