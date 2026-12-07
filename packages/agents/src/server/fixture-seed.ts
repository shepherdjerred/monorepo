import { createHash } from "node:crypto";
import { cocoaSeconds } from "#domain/brim.ts";
import {
  PLAN_BLOB_PREFIX,
  createMemoryBrimArchive,
  type AgentsArchive,
  type FixtureTranscriptRecord,
} from "#infrastructure/brim-archive.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";

const PLAN_MARKDOWN = `# Central Agent Metadata Registry Plan

## Goals
- Fold \`brim-service\` into \`packages/agents\` on PostgreSQL.
- Track active and historical agents across macbook, karpathy, and temporal.
- Link Tracker issues, Forum discussions, Incidents, PRs, and transitive Deliveries.

## Verification
- Unit tests + Postgres integration tests via \`@shepherdjerred/test-postgres\`.
`;

const COORDINATOR_KEY = "claude-code:sess-macbook-registry-01";
const SUBAGENT_KEY = "codex:sess-karpathy-backend-02";
const TEMPORAL_KEY = "temporal:wf-incident-commander-14";
const HISTORICAL_KEY = "antigravity:sess-macbook-brim-migration-00";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function seedAgents(
  repository: AgentsRepository,
  times: {
    readonly now: Date;
    readonly twoMinutesAgo: Date;
    readonly tenMinutesAgo: Date;
    readonly twoHoursAgo: Date;
    readonly yesterday: Date;
  },
): Promise<void> {
  await repository.registerAgent(
    {
      agent: {
        key: COORDINATOR_KEY,
        kind: "agent",
        name: "Central Agent Registry Coordinator",
        metadata: {
          harness: "claude-code",
          harnessVersion: "2.1.14",
          model: "claude-opus-4-6",
          effort: "high",
          hostname: "macbook",
          machineId: "macbook-pro-m4",
          platform: "darwin",
          sessionId: "sess-macbook-registry-01",
          brimSessionId: "brim-sess-macbook-01",
          costProvenance: "subscription_quota",
          branch: "central-agent-registry",
          worktree:
            "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
          herdrCoreId: "macbook",
          hcTerminal: "t12",
          hcAddress: "hc://macbook/t12",
          herdrSpace: "sp-monorepo",
          herdrSpaceName: "monorepo",
          herdrTab: "tab-registry",
          herdrTabName: "Registry",
          herdrPane: "pane-1",
        },
      },
      status: "active",
      source: "herdr-daemon",
      observedAt: times.twoMinutesAgo.toISOString(),
    },
    times.twoMinutesAgo,
  );

  await repository.registerAgent(
    {
      agent: {
        key: SUBAGENT_KEY,
        kind: "agent",
        name: "Agents Backend Implementer",
        metadata: {
          parentKey: COORDINATOR_KEY,
          harness: "codex",
          harnessVersion: "0.91.0",
          model: "gpt-5.4",
          effort: "high",
          hostname: "karpathy",
          machineId: "karpathy-linux",
          platform: "linux",
          sessionId: "sess-karpathy-backend-02",
          brimSessionId: "brim-sess-karpathy-02",
          costProvenance: "api_billed",
          branch: "central-agent-registry",
          worktree: "/srv/herdr/worktrees/monorepo/central-agent-registry",
          herdrCoreId: "karpathy",
          hcTerminal: "t4",
          hcAddress: "hc://karpathy/t4",
          herdrSpace: "sp-monorepo",
          herdrSpaceName: "monorepo",
        },
      },
      status: "active",
      source: "herdr-daemon",
      observedAt: times.now.toISOString(),
    },
    times.now,
  );

  await repository.registerAgent(
    {
      agent: {
        key: TEMPORAL_KEY,
        kind: "runner",
        name: "Incident Commander Workflow",
        metadata: {
          harness: "temporal",
          model: "claude-sonnet-4-6",
          hostname: "temporal-worker-0",
          machineId: "talos-node-1",
          platform: "linux",
          sessionId: "wf-incident-commander-14",
          costProvenance: "api_billed",
        },
      },
      status: "stale",
      source: "temporal",
      observedAt: times.tenMinutesAgo.toISOString(),
    },
    times.tenMinutesAgo,
  );

  await repository.registerAgent(
    {
      agent: {
        key: HISTORICAL_KEY,
        kind: "agent",
        name: "Brim Schema Audit",
        metadata: {
          harness: "antigravity",
          model: "gemini-2.5-pro",
          effort: "medium",
          hostname: "macbook",
          machineId: "macbook-pro-m4",
          platform: "darwin",
          sessionId: "sess-macbook-brim-migration-00",
          branch: "brim-audit",
          worktree: "/Users/jerred/.herdr/worktrees/monorepo/brim-audit",
        },
      },
      status: "active",
      source: "herdr-daemon",
      observedAt: times.yesterday.toISOString(),
    },
    times.yesterday,
  );
  await repository.endAgent(
    {
      agentKey: HISTORICAL_KEY,
      exitReason: "completed",
      endedAt: times.twoHoursAgo.toISOString(),
    },
    times.twoHoursAgo,
  );
}

async function seedWorktreesLinksAndPlans(
  repository: AgentsRepository,
  times: {
    readonly now: Date;
    readonly tenMinutesAgo: Date;
    readonly twoHoursAgo: Date;
  },
  planS3Key: string,
): Promise<void> {
  await repository.reportWorktree(
    {
      machineId: "macbook-pro-m4",
      hostname: "macbook",
      path: "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
      repo: "shepherdjerred/monorepo",
      branch: "central-agent-registry",
      headSha: "1a2b3c4d5e6f7890",
      dirty: true,
      agentKey: COORDINATOR_KEY,
      observedAt: times.now.toISOString(),
    },
    times.now,
  );
  await repository.reportWorktree(
    {
      machineId: "karpathy-linux",
      hostname: "karpathy",
      path: "/srv/herdr/worktrees/monorepo/central-agent-registry",
      repo: "shepherdjerred/monorepo",
      branch: "central-agent-registry",
      headSha: "1a2b3c4d5e6f7890",
      dirty: false,
      agentKey: SUBAGENT_KEY,
      observedAt: times.now.toISOString(),
    },
    times.now,
  );
  await repository.reportWorktree(
    {
      machineId: "macbook-pro-m4",
      hostname: "macbook",
      path: "/Users/jerred/.herdr/worktrees/monorepo/brim-audit",
      repo: "shepherdjerred/monorepo",
      branch: "brim-audit",
      agentKey: HISTORICAL_KEY,
      removed: true,
      observedAt: times.twoHoursAgo.toISOString(),
    },
    times.twoHoursAgo,
  );

  const coordinatorLinks = await repository.upsertLinks(
    {
      agentKey: COORDINATOR_KEY,
      source: "fixture-seed",
      links: [
        {
          kind: "tracker_issue",
          ref: "AI-412",
          role: "primary",
          title: "Build Central Agent Metadata Registry",
          url: "https://tracker.sjer.red/issues/AI-412",
          status: "in_progress",
        },
        {
          kind: "forum_post",
          ref: "FM-310",
          role: "discussion",
          title: "Folding brim-service into packages/agents",
          url: "https://tracker.sjer.red/forum/FM-310",
          status: "open",
        },
        {
          kind: "artifact",
          ref: "art-registry-plan",
          role: "plan",
          title: "Architecture & Migration Plan",
          url: "https://artifacts.sjer.red/art-registry-plan",
        },
        {
          kind: "pr",
          ref: "shepherdjerred/monorepo#5201",
          role: "authored",
          title: "feat(agents): canonical registry and folded brim backend",
          url: "https://github.com/shepherdjerred/monorepo/pull/5201",
          status: "open",
        },
        {
          kind: "trace",
          ref: "trace-9f8e7d6c5b4a",
          role: "telemetry",
          title: "Registry bootstrap trace",
        },
      ],
    },
    times.now,
  );
  const prLink = coordinatorLinks.links.find((link) => link.kind === "pr");
  if (prLink !== undefined) {
    await repository.upsertLinks(
      {
        agentKey: COORDINATOR_KEY,
        source: "delivery",
        links: [
          {
            kind: "delivery",
            ref: "rel-agents-20261206",
            role: "release",
            title: "agents release 20261206",
            url: "https://delivery.sjer.red/releases/rel-agents-20261206",
            status: "queued",
            viaLinkId: prLink.id,
          },
        ],
      },
      times.now,
    );
  }

  await repository.upsertLinks(
    {
      agentKey: TEMPORAL_KEY,
      source: "incidents",
      links: [
        {
          kind: "incident",
          ref: "INC-14",
          role: "commander",
          title: "Delivery dispatch queue stalled",
          url: "https://incidents.sjer.red/INC-14",
          status: "mitigated",
        },
        {
          kind: "alert",
          ref: "DeliveryQueueStalled",
          role: "trigger",
          title: "DeliveryQueueStalled alert firing",
          status: "resolved",
        },
      ],
    },
    times.tenMinutesAgo,
  );

  await repository.upsertPlan(
    {
      agentKey: COORDINATOR_KEY,
      title: "Central Agent Metadata Registry Plan",
      sourcePath: "/Users/jerred/.claude/plans/central-agent-registry.md",
      machineId: "macbook-pro-m4",
      artifactId: "art-registry-plan",
      artifactUrl: "https://artifacts.sjer.red/art-registry-plan",
      s3Key: planS3Key,
      sha256: sha256(PLAN_MARKDOWN),
      bytes: Buffer.byteLength(PLAN_MARKDOWN, "utf8"),
    },
    times.now,
  );
}

async function seedBrimState(
  repository: AgentsRepository,
  now: Date,
  twoMinutesAgo: Date,
): Promise<void> {
  const collectedAt = cocoaSeconds(twoMinutesAgo);
  await repository.publishMacBook(
    {
      version: 1,
      collectedAt,
      quotas: [
        {
          provider: "claude-code",
          status: "current",
          snapshot: {
            provider: "claude-code",
            accountLabel: "jerred@sjer.red",
            plan: { name: "Max 20x", monthlyCostUSD: 200 },
            sourceTimestamp: collectedAt,
            windows: [
              {
                id: "5h",
                label: "5-hour rolling",
                kind: { rolling: { durationSeconds: 18_000 } },
                usedPercent: 42,
                resetAt: collectedAt + 7200,
                sourceTimestamp: collectedAt,
              },
              {
                id: "weekly",
                label: "Weekly",
                kind: { weekly: {} },
                usedPercent: 31,
                resetAt: collectedAt + 259_200,
                sourceTimestamp: collectedAt,
              },
            ],
          },
        },
        {
          provider: "codex",
          status: "current",
          snapshot: {
            provider: "codex",
            accountLabel: "jerred@sjer.red",
            plan: { name: "Pro", monthlyCostUSD: 200 },
            sourceTimestamp: collectedAt,
            windows: [
              {
                id: "5h",
                label: "5-hour rolling",
                kind: { rolling: { durationSeconds: 18_000 } },
                usedPercent: 18,
                resetAt: collectedAt + 10_800,
                sourceTimestamp: collectedAt,
              },
            ],
          },
        },
      ],
      billing: [
        {
          platform: "anthropic",
          status: "current",
          snapshot: {
            platform: "anthropic",
            workspaceNames: ["Personal"],
            monthlySpend: 38.4,
            projectedSpend: 92.1,
            sourceTimestamp: collectedAt,
            creditsRemaining: 120,
            creditGrants: [
              { kind: "purchased", remainingUSD: 120, expiresAt: null },
            ],
          },
        },
      ],
      quotaHistory: [
        {
          provider: "claude-code",
          windowID: "5h",
          label: "5-hour rolling",
          kind: { rolling: { durationSeconds: 18_000 } },
          usedPercent: 42,
          recordedAt: collectedAt,
          resetAt: collectedAt + 7200,
        },
      ],
    },
    now,
  );

  await repository.putHerdrPriority(
    "macbook",
    "t12",
    { priority: "p0", title: "Central Agent Registry", machineName: "MacBook" },
    now,
  );
  await repository.putHerdrPriority(
    "karpathy",
    "t4",
    { priority: "p1", title: "Backend Implementer", machineName: "Karpathy" },
    now,
  );
}

export async function seedFixtureData(
  repository: AgentsRepository,
  now: Date = new Date("2026-12-06T20:00:00.000Z"),
): Promise<{ readonly archive: AgentsArchive }> {
  const times = {
    now,
    twoMinutesAgo: new Date(now.getTime() - 2 * 60 * 1000),
    tenMinutesAgo: new Date(now.getTime() - 10 * 60 * 1000),
    twoHoursAgo: new Date(now.getTime() - 2 * 60 * 60 * 1000),
    yesterday: new Date(now.getTime() - 24 * 60 * 60 * 1000),
  };
  const planS3Key = `${PLAN_BLOB_PREFIX}macbook-pro-m4/central-agent-registry.md`;
  await seedAgents(repository, times);
  await seedWorktreesLinksAndPlans(repository, times, planS3Key);
  await seedBrimState(repository, now, times.twoMinutesAgo);

  const syncIso = times.twoMinutesAgo.toISOString();
  const transcripts: FixtureTranscriptRecord[] = [
    {
      sessionId: "sess-macbook-registry-01",
      brimSessionId: "brim-sess-macbook-01",
      source: "claude-mirror",
      title: "Central Agent Metadata Registry Design & Rollout",
      workspace:
        "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
      createdAt: times.twoHoursAgo.toISOString(),
      updatedAt: syncIso,
      messages: [
        {
          role: "user",
          text: "Fold brim-service into packages/agents and build the canonical Agent Metadata Registry.",
          timestamp: times.twoHoursAgo.toISOString(),
        },
        {
          role: "assistant",
          text: "Designing Prisma 7 PostgreSQL tables, pure domain rules, and compatible Brim HTTP routes.",
          timestamp: times.tenMinutesAgo.toISOString(),
        },
      ],
    },
  ];
  const devices = [
    {
      machineId: "macbook-pro-m4",
      displayName: "MacBook Pro",
      lastArchivedAt: syncIso,
      lastIndexedAt: syncIso,
    },
    {
      machineId: "karpathy-linux",
      displayName: "Karpathy",
      lastArchivedAt: times.tenMinutesAgo.toISOString(),
      lastIndexedAt: syncIso,
    },
  ];
  return {
    archive: createMemoryBrimArchive({
      status: { lastSuccessfulSyncAt: syncIso, devices },
      planContents: new Map([[planS3Key, PLAN_MARKDOWN]]),
      transcripts,
    }),
  };
}
