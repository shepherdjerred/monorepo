import type {
  AgentRecord,
  LinkWithAgent,
  ListAgentsOutput,
} from "@shepherdjerred/agents/contract";

const DEFAULT_TEST_ISO = "2026-12-22T18:00:00.000Z";

export function makeEmptyAgentList(
  items: readonly AgentRecord[] = [],
): ListAgentsOutput {
  return {
    items: [...items],
    nextCursor: null,
    total: items.length,
    countsByKey: {},
    prioritiesByKey: {},
    topLinksByKey: {},
    usageByKey: {},
  };
}

export function makeTestAgent(
  overrides: Partial<AgentRecord> & Pick<AgentRecord, "id" | "key" | "name">,
): AgentRecord {
  return {
    kind: "agent",
    initiator: "human",
    parentKey: null,
    launchId: null,
    hostname: "macbook",
    machineId: "macbook-pro",
    platform: "darwin",
    harness: "claude-code",
    harnessVersion: "2.1.0",
    executable: null,
    model: "claude-opus-4-6",
    effort: "high",
    sessionId: "sess-test",
    sessionFile: null,
    sessionLink: null,
    brimSessionId: null,
    costProvenance: "subscription_quota",
    herdrCoreId: "macbook",
    hcTerminal: "t12",
    hcAddress: "hc://macbook/t12",
    herdrSpace: "sp-mono",
    herdrSpaceName: "monorepo",
    herdrTab: "tab-1",
    herdrTabName: "Main",
    herdrPane: null,
    status: "active",
    terminalState: "running",
    startedAt: DEFAULT_TEST_ISO,
    lastHeartbeatAt: DEFAULT_TEST_ISO,
    lastActivityAt: DEFAULT_TEST_ISO,
    endedAt: null,
    exitReason: null,
    seenCount: 1,
    firstMetadata: {},
    metadata: {},
    createdAt: DEFAULT_TEST_ISO,
    updatedAt: DEFAULT_TEST_ISO,
    ...overrides,
  };
}

export function makeTestPrLink(input: {
  readonly id: string;
  readonly pr: number;
  readonly agent: AgentRecord;
  readonly title?: string;
  readonly role?: string;
  readonly now?: string;
}): LinkWithAgent {
  const now = input.now ?? DEFAULT_TEST_ISO;
  return {
    id: input.id,
    agentId: input.agent.id,
    kind: "pr",
    role: input.role ?? "owner",
    refId: `shepherdjerred/monorepo#${String(input.pr)}`,
    title: input.title ?? `PR #${String(input.pr)}`,
    url: `https://github.com/shepherdjerred/monorepo/pull/${String(input.pr)}`,
    status: "open",
    viaLinkId: null,
    metadata: {},
    createdAt: now,
    updatedAt: now,
    agent: input.agent,
  };
}
