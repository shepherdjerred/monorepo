import {
  createRecordedRegistryFetch,
  flushMicrotasks,
} from "@shepherdjerred/agent-identity/testing";
import { describe, expect, it } from "vitest";
import { ActorMetadataSchema, ActorSchema } from "#shared/actor.ts";
import {
  createTrackerAgentsReporter,
  createTrackerAgentsReporterFromEnv,
} from "./agents-registry.ts";

const sampleActor = ActorSchema.parse({
  key: "claude-code:sess-1",
  kind: "agent",
  name: "Claude",
  metadata: {
    harness: "claude-code",
    model: "claude-opus-4-6",
    effort: "high",
    sessionFile: "/tmp/transcript.jsonl",
    herdrCoreId: "core-1",
    machineId: "macbook",
    launchId: "launch-1",
    brimSessionId: "brim-1",
    costProvenance: "subscription_quota",
    herdrSpaceName: "monorepo",
    herdrTabName: "agents",
    herdrPane: "pane-1",
  },
});

describe("ActorMetadataSchema", () => {
  it("accepts legacy and extended AgentMetadata fields", () => {
    const parsed = ActorMetadataSchema.parse({
      harness: "codex",
      herdrWorkspace: "ws-1",
      hcTerminal: "term-1",
      effort: "medium",
      sessionFile: "/var/log/session.jsonl",
      herdrCoreId: "core-2",
      machineId: "karpathy",
      launchId: "launch-2",
      brimSessionId: "brim-2",
      costProvenance: "api_billed",
      herdrSpaceName: "main",
      herdrTabName: "dev",
      herdrPane: "pane-2",
    });
    expect(parsed.effort).toBe("medium");
    expect(parsed.costProvenance).toBe("api_billed");
    expect(parsed.herdrWorkspace).toBe("ws-1");
  });
});

describe("TrackerAgentsReporter (disabled & errors)", () => {
  it("is a complete no-op when AGENTS_API_URL is unset", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const reporter = createTrackerAgentsReporterFromEnv(
      {},
      { fetch: fetchMock },
    );

    expect(reporter.enabled).toBe(false);
    reporter.recordIssueCreated(
      sampleActor,
      { identifier: "AI-1", title: "Ship registry" },
      "codex:sess-2",
    );
    reporter.recordIssueAssigned(
      sampleActor,
      { identifier: "AI-1", title: "Ship registry" },
      "codex:sess-2",
    );
    reporter.recordIssueCommented(sampleActor, {
      identifier: "AI-1",
      title: "Ship registry",
    });
    reporter.recordForumPostCreated(
      sampleActor,
      { identifier: "FM-1", title: "Status update" },
      "codex:sess-2",
    );
    reporter.recordForumPostOwned(
      sampleActor,
      { identifier: "FM-1", title: "Status update" },
      "codex:sess-2",
    );
    reporter.recordForumReplyCreated(sampleActor, {
      identifier: "FM-1",
      title: "Status update",
    });

    await flushMicrotasks();
    expect(requests).toHaveLength(0);
  });

  it("swallows network errors in best-effort mode", async () => {
    const errors: string[] = [];
    const reporter = createTrackerAgentsReporter({
      baseUrl: "https://agents.example.test",
      fetch: () => Promise.reject(new Error("connection refused")),
      onError: (error) => {
        errors.push(error.code);
      },
    });

    reporter.recordIssueCommented(sampleActor, {
      identifier: "AI-1",
      title: "Failing push",
    });
    await flushMicrotasks();
    expect(errors).toEqual(["network", "network"]);
  });
});

describe("TrackerAgentsReporter (link emission)", () => {
  it("emits registerAgent and tracker_issue links for create, assign, and comment", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const reporter = createTrackerAgentsReporter({
      baseUrl: "https://agents.example.test",
      token: "secret-token",
      publicOrigin: "https://tracker.example.test",
      fetch: fetchMock,
    });

    expect(reporter.enabled).toBe(true);
    reporter.recordIssueCreated(
      sampleActor,
      { identifier: "AI-42", title: "Integrate registry" },
      "codex:sess-99",
    );
    reporter.recordIssueCommented(sampleActor, {
      identifier: "AI-42",
      title: "Integrate registry",
    });
    reporter.recordIssueAssigned(
      sampleActor,
      { identifier: "AI-42", title: "Integrate registry" },
      sampleActor.key,
    );

    await flushMicrotasks();

    const registerCalls = requests.filter((req) =>
      req.url.endsWith("/trpc/agents.register"),
    );
    const linkCalls = requests.filter((req) =>
      req.url.endsWith("/trpc/agents.upsertLinks"),
    );
    expect(registerCalls).toHaveLength(3);
    expect(registerCalls[0]?.authorization).toBe("Bearer secret-token");
    expect(linkCalls).toHaveLength(4);
    expect(linkCalls.map((req) => req.body)).toEqual([
      {
        agentKey: "claude-code:sess-1",
        source: "tracker",
        links: [
          {
            kind: "tracker_issue",
            ref: "AI-42",
            title: "Integrate registry",
            url: "https://tracker.example.test/issues/AI-42",
            source: "tracker",
            role: "creator",
          },
        ],
      },
      {
        agentKey: "codex:sess-99",
        source: "tracker",
        links: [
          {
            kind: "tracker_issue",
            ref: "AI-42",
            title: "Integrate registry",
            url: "https://tracker.example.test/issues/AI-42",
            source: "tracker",
            role: "assignee",
          },
        ],
      },
      {
        agentKey: "claude-code:sess-1",
        source: "tracker",
        links: [
          {
            kind: "tracker_issue",
            ref: "AI-42",
            title: "Integrate registry",
            url: "https://tracker.example.test/issues/AI-42",
            source: "tracker",
            role: "commenter",
          },
        ],
      },
      {
        agentKey: "claude-code:sess-1",
        source: "tracker",
        links: [
          {
            kind: "tracker_issue",
            ref: "AI-42",
            title: "Integrate registry",
            url: "https://tracker.example.test/issues/AI-42",
            source: "tracker",
            role: "assignee",
          },
        ],
      },
    ]);
  });

  it("emits registerAgent and forum_post links for create, own, and reply", async () => {
    const { requests, fetch: fetchMock } = createRecordedRegistryFetch();
    const reporter = createTrackerAgentsReporterFromEnv(
      {
        AGENTS_API_URL: "https://agents.example.test",
        AGENTS_SERVICE_TOKEN: "svc-token",
        TRACKER_PUBLIC_ORIGIN: "https://tracker.example.test/",
      },
      { fetch: fetchMock },
    );

    reporter.recordForumPostCreated(
      sampleActor,
      { identifier: "FM-7", title: "Registry rollout" },
      sampleActor.key,
    );
    reporter.recordForumPostOwned(
      sampleActor,
      { identifier: "FM-7", title: "Registry rollout" },
      "codex:owner-1",
    );
    reporter.recordForumReplyCreated(sampleActor, {
      identifier: "FM-7",
      title: "Registry rollout",
    });

    await flushMicrotasks();

    const linkCalls = requests.filter((req) =>
      req.url.endsWith("/trpc/agents.upsertLinks"),
    );
    expect(linkCalls.map((req) => req.body)).toEqual([
      {
        agentKey: "claude-code:sess-1",
        source: "tracker",
        links: [
          {
            kind: "forum_post",
            ref: "FM-7",
            title: "Registry rollout",
            url: "https://tracker.example.test/forum/FM-7",
            source: "tracker",
            role: "creator",
          },
          {
            kind: "forum_post",
            ref: "FM-7",
            title: "Registry rollout",
            url: "https://tracker.example.test/forum/FM-7",
            source: "tracker",
            role: "owner",
          },
        ],
      },
      {
        agentKey: "codex:owner-1",
        source: "tracker",
        links: [
          {
            kind: "forum_post",
            ref: "FM-7",
            title: "Registry rollout",
            url: "https://tracker.example.test/forum/FM-7",
            source: "tracker",
            role: "owner",
          },
        ],
      },
      {
        agentKey: "claude-code:sess-1",
        source: "tracker",
        links: [
          {
            kind: "forum_post",
            ref: "FM-7",
            title: "Registry rollout",
            url: "https://tracker.example.test/forum/FM-7",
            source: "tracker",
            role: "replier",
          },
        ],
      },
    ]);
  });
});
