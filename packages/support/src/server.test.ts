import {
  AGENT_IDENTITY_HEADER,
  encodeAgentIdentityHeader,
} from "@shepherdjerred/agent-identity/schema";
import { afterAll, expect, test } from "vitest";
import { PrismaClient } from "#prisma/client.ts";
import { adapterScope, agentScope, hubScope } from "./access.ts";
import { loadBootstrap, machineCredentials } from "./config.ts";
import { createDatabaseAdapter } from "./db.ts";
import { createApp } from "./server.ts";
import { installModerationRoutes } from "./router/moderation.ts";
import { SupportStore } from "./store/index.ts";

const origin = "https://support.tailnet-1a49.ts.net";
const login = "shepherdjerred@gmail.com";
const agentToken = "agent-token-for-local-tests";
const countsToken = "counts-token-for-local-tests";
const mediaToken = "media-token-for-local-tests";
const scoutWebToken = "scout-web-token-for-local-tests";
const githubIngestToken = "github-ingest-credential-for-local-tests";
const githubDeliveryToken = "github-delivery-credential-for-local-tests";
const github = {
  product: "scout",
  channel: "github-issue",
  environment: "prod",
};
const scoutAttachmentWorkerToken =
  "scout-attachment-worker-token-for-local-tests";
const scoutNotificationWorkerToken =
  "scout-notification-worker-token-for-local-tests";
const db = new PrismaClient({
  adapter: createDatabaseAdapter("postgresql://localhost/support_unused"),
});
const server = createApp({
  store: new SupportStore(db),
  moderationRoutes: (app) => {
    installModerationRoutes(app, {
      db,
      origin,
      enabled: () => Promise.resolve(true),
      classify: undefined,
      readImage: () => Promise.reject(new Error("Image access was denied")),
    });
  },
  trackerIssues: {
    search: () =>
      Promise.resolve({
        ok: true,
        data: { items: [{ id: "AI-801", title: "Synthetic Tracker issue" }] },
      }),
    create: () =>
      Promise.reject(new Error("No operator creation is exercised here")),
  },
  repliesEnabled: () => Promise.resolve(false),
  codeDrafts: () =>
    Promise.reject(new Error("The disabled flag must block model access")),
  credentials: [
    {
      id: "toolkit",
      token: agentToken,
      scopes: [agentScope, "support:product:scout"],
    },
    { id: "hub", token: countsToken, scopes: [hubScope] },
    {
      id: "scout-web-beta",
      token: scoutWebToken,
      scopes: [
        adapterScope({
          product: "scout",
          channel: "scout-web",
          environment: "beta",
        }),
      ],
    },
    {
      id: "scout-attachments-beta",
      token: scoutAttachmentWorkerToken,
      scopes: ["support:adapter:scout:beta:scout-attachments"],
    },
    {
      id: "scout-notifications-beta",
      token: scoutNotificationWorkerToken,
      scopes: ["support:adapter:scout:beta:scout-notifications"],
    },
    {
      id: "media-prod",
      token: mediaToken,
      scopes: [
        adapterScope({
          product: "media",
          channel: "media",
          environment: "prod",
        }),
      ],
    },
    ...machineCredentials(
      loadBootstrap({
        DATABASE_URL: "postgresql://localhost/support_unused",
        SUPPORT_GITHUB_INGEST_TOKEN: githubIngestToken,
        SUPPORT_GITHUB_DELIVERY_TOKEN: githubDeliveryToken,
      }),
    ),
  ],
});

test("the moderation reveal rejects untrusted origins without reading content", async () => {
  const response = await server.fetch(
    new Request(`${origin}/api/support-content/SUP-1/title`, {
      method: "POST",
      headers: {
        "Tailscale-User-Login": login,
        Origin: "https://unexpected.invalid",
      },
    }),
    "127.0.0.1",
  );
  expect(response.status).toBe(403);
});

test("moderation content responses are private and cannot be cached", async () => {
  const response = await server.fetch(
    new Request(`${origin}/api/support-content/invalid/title`, {
      method: "POST",
      headers: { "Tailscale-User-Login": login, Origin: origin },
    }),
    "127.0.0.1",
  );
  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

test("the operator listener never mounts the public feedback form", async () => {
  const response = await server.fetch(
    new Request(
      "https://support.better-skill-capped.example/submit-bsk-feedback",
      {
        method: "POST",
        headers: { "Tailscale-User-Login": login },
      },
    ),
    "127.0.0.1",
  );
  expect(response.status).toBe(404);
});
afterAll(async () => {
  await db.$disconnect();
});

function rpc(
  path: string,
  {
    input,
    bearer,
    peer = "127.0.0.1",
    viewer,
    attributed = false,
    from,
  }: {
    input?: unknown;
    bearer?: string;
    peer?: string;
    viewer?: string;
    attributed?: boolean;
    from?: string;
  } = {},
): Promise<Response> {
  const headers = new Headers();
  if (bearer !== undefined) headers.set("Authorization", `Bearer ${bearer}`);
  if (viewer !== undefined) headers.set("Tailscale-User-Login", viewer);
  if (from !== undefined) headers.set("Origin", from);
  if (input !== undefined) headers.set("Content-Type", "application/json");
  if (attributed) {
    headers.set(
      AGENT_IDENTITY_HEADER,
      encodeAgentIdentityHeader({
        kind: "agent",
        key: "codex:local-support-test",
        name: "Local Support test",
      }),
    );
  }
  return server.fetch(
    new Request(`${origin}/trpc/${path}`, {
      headers,
      ...(input === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(input) }),
    }),
    peer,
  );
}

test("keeps Media receipt lookup behind the Media adapter credential and stage", async () => {
  const input = {
    environment: "beta",
    requesterId: "synthetic-media-requester",
    requestId: "synthetic-report",
  };
  const query = `adapters.mediaReceipt?input=${encodeURIComponent(JSON.stringify(input))}`;
  for (const bearer of [scoutWebToken, mediaToken, agentToken]) {
    const response = await rpc(query, { bearer });
    expect(response.status).toBe(403);
  }
});

test("reports liveness, readiness, and metrics", async () => {
  for (const route of ["/healthz", "/readyz", "/metrics"]) {
    const response = await server.app.request(route);
    expect(response.status).toBe(200);
  }
});

test("accepts only the operator from the private proxy", async () => {
  const requests = [
    [{ viewer: login }, 200],
    [{ viewer: login, peer: "10.0.0.20" }, 401],
    [{ viewer: "viewer@example.com" }, 403],
    [{ viewer: login, bearer: "invalid" }, 401],
    [{}, 403],
  ] as const;
  for (const [options, status] of requests) {
    const response = await rpc("whoami", options);
    expect(response.status).toBe(status);
  }
});

test("restricts Tracker follow-ups to operators", async () => {
  const query = new URLSearchParams({
    input: JSON.stringify({ trackerId: "AI-420" }),
  });
  const route = `trackerFollowups?${query}`;
  const agent = await rpc(route, { bearer: agentToken });
  const adapter = await rpc(route, { bearer: mediaToken });
  expect(agent.status).toBe(403);
  expect(adapter.status).toBe(401);
  const lifecycle = new URLSearchParams({
    input: JSON.stringify({ id: "SUP-420" }),
  });
  const agentLifecycle = await rpc(`trackerIssueLifecycle?${lifecycle}`, {
    bearer: agentToken,
  });
  expect(agentLifecycle.status).toBe(403);
  const queue = `trackerFollowupQueue?${new URLSearchParams({ input: "{}" })}`;
  const [agentQueue, adapterQueue] = await Promise.all([
    rpc(queue, { bearer: agentToken }),
    rpc(queue, { bearer: mediaToken }),
  ]);
  expect(agentQueue.status).toBe(403);
  expect(adapterQueue.status).toBe(401);
});

test("restricts Tracker issue search and creation to the case operator", async () => {
  const search = `trackerSearch?${new URLSearchParams({
    input: JSON.stringify({ query: "Synthetic Tracker" }),
  })}`;
  const input = {
    id: "SUP-801",
    expectedRevision: 1,
    requestId: crypto.randomUUID(),
    title: "Reviewed title",
    summary: "Reviewed summary",
  };
  const [allowed, agentRead, adapterRead, agentWrite, untrustedFields] =
    await Promise.all([
      rpc(search, { viewer: login }),
      rpc(search, { bearer: agentToken }),
      rpc(search, { bearer: mediaToken }),
      rpc("trackerCreate", { bearer: agentToken, attributed: true, input }),
      rpc("trackerCreate", {
        viewer: login,
        from: origin,
        input: { ...input, requester: "Unexpected" },
      }),
    ]);
  expect([
    allowed.status,
    agentRead.status,
    adapterRead.status,
    agentWrite.status,
    untrustedFields.status,
  ]).toEqual([200, 403, 401, 403, 400]);
  expect(await allowed.json()).toMatchObject({
    result: {
      data: { items: [{ id: "AI-801", title: "Synthetic Tracker issue" }] },
    },
  });
});

test("requires a same-origin operator mutation", async () => {
  const response = await rpc("approve", {
    viewer: login,
    from: "https://unrelated.example",
    input: {
      id: "SUP-1",
      body: "Reply",
      expectedRevision: 1,
      requestId: "approve-1",
    },
  });
  expect(response.status).toBe(403);
});

test("limits code drafting to operators and rejects pasted case context", async () => {
  const input = {
    id: "SUP-1",
    question: "Can Scout disable automatic match notifications?",
    expectedRevision: 1,
    requestId: "draft-code-1",
  };
  const responses = await Promise.all([
    rpc("draftFromCode", { bearer: agentToken, attributed: true, input }),
    rpc("draftFromCode", {
      viewer: login,
      from: origin,
      input: { ...input, transcript: "Private case message" },
    }),
    rpc("draftFromCode", {
      viewer: login,
      from: origin,
      input: {
        ...input,
        question: "Can you inspect https://example.com/private?",
      },
    }),
  ]);
  expect(responses.map(({ status }) => status)).toEqual([403, 400, 400]);
});

test("keeps configured code drafting unavailable while its rollout flag is off", async () => {
  const available = await rpc("codeDraftsAvailable", { viewer: login });
  expect(await available.json()).toMatchObject({ result: { data: false } });
  const attempt = await rpc("draftFromCode", {
    viewer: login,
    from: origin,
    input: {
      id: "SUP-1",
      question: "Can Scout disable automatic match notifications?",
      expectedRevision: 1,
      requestId: "disabled-draft",
    },
  });
  expect(attempt.status).toBe(412);
});

test("separates agent attribution from operator authority", async () => {
  const me = await rpc("whoami", {
    bearer: agentToken,
    viewer: login,
    attributed: true,
  });
  expect(me.headers.get("cache-control")).toBe("private, no-store");
  expect(await me.json()).toMatchObject({
    result: {
      data: {
        role: "agent",
        id: "codex:local-support-test",
        products: ["scout"],
      },
    },
  });
  const input = {
    id: "SUP-1",
    body: "Reply",
    expectedRevision: 1,
    requestId: "approve-1",
  };
  const approve = await rpc("approve", {
    bearer: agentToken,
    viewer: login,
    attributed: true,
    input,
  });
  const note = await rpc("note", { bearer: agentToken, input });
  expect(approve.status).toBe(403);
  expect(note.status).toBe(403);
});

test("keeps count credentials out of case APIs and stops agents from calling adapters", async () => {
  const countsViewer = await rpc("whoami", { bearer: countsToken });
  expect(countsViewer.status).toBe(401);
  const input = {
    product: "scout",
    channel: "scout-discord",
    environment: "prod",
    eventId: "event",
    conversationId: "conversation",
    requesterId: "member",
    requester: "Member",
    title: "Scout",
    body: "Example",
  };
  for (const bearer of [agentToken, mediaToken]) {
    const response = await rpc("adapters.ingest", { bearer, input });
    expect(response.status).toBe(403);
  }
});

test("answers 404 for an unknown API route", async () => {
  const response = await server.app.request("/api/missing");
  expect(response.status).toBe(404);
});

test("separates authenticated GitHub inlet from approved reply delivery", async () => {
  const event = { environment: "prod", event: "issues", payload: {} };
  const claim = { ...github, requestId: "claim", workerId: "github-delivery" };
  const settlement = {
    ...github,
    id: "47db94d9-8d66-41e4-9afb-cc5bc22751b0",
    attemptId: "b258dd98-22c6-4c50-968f-71157803fd68",
    state: "unknown",
  };
  const checks = [
    ["adapters.githubEvent", githubIngestToken, event, 200],
    ["adapters.githubEvent", githubDeliveryToken, event, 403],
    ["adapters.claimDelivery", githubIngestToken, claim, 403],
    ["adapters.updateDelivery", githubIngestToken, settlement, 403],
    // Only the delivery grant reaches the reply pause check.
    ["adapters.claimDelivery", githubDeliveryToken, claim, 503],
    [
      "adapters.githubEvent",
      githubIngestToken,
      { ...event, environment: "beta" },
      403,
    ],
  ] as const;
  for (const [path, bearer, input, status] of checks) {
    const response = await rpc(path, { bearer, input });
    expect(response.status, path).toBe(status);
  }
});

test("keeps Scout automatic notices in the correct stage and worker scope", async () => {
  for (const bearer of [scoutWebToken, scoutAttachmentWorkerToken]) {
    await expect(
      rpc("adapters.scoutNotifications.claim", {
        bearer,
        input: { environment: "beta" },
      }),
    ).resolves.toMatchObject({ status: 403 });
  }
  await expect(
    rpc("adapters.scoutNotifications.claim", {
      bearer: scoutNotificationWorkerToken,
      input: { environment: "prod" },
    }),
  ).resolves.toMatchObject({ status: 403 });
  await expect(
    rpc("adapters.scoutNotifications.reject", {
      bearer: scoutNotificationWorkerToken,
      input: {
        environment: "beta",
        requesterId: "discord:100000000000000001",
        sourceId: "100000000000000002",
        reason: "rate-limited",
      },
    }),
  ).resolves.toMatchObject({ status: 403 });
});

test("scopes Scout screenshot jobs to their stage and keeps worker credentials out of web writes", async () => {
  await expect(
    rpc("adapters.scoutAttachments.claim", {
      bearer: scoutWebToken,
      input: { environment: "beta" },
    }),
  ).resolves.toMatchObject({ status: 403 });
  await expect(
    rpc("adapters.scoutAttachments.claim", {
      bearer: scoutAttachmentWorkerToken,
      input: { environment: "prod" },
    }),
  ).resolves.toMatchObject({ status: 403 });
  await expect(
    rpc("adapters.scoutAttachments.remove", {
      bearer: scoutAttachmentWorkerToken,
      input: {
        environment: "beta",
        requesterId: "discord:100000000000000001",
        id: crypto.randomUUID(),
      },
    }),
  ).resolves.toMatchObject({ status: 403 });
});

test("requires the exact Scout channel and stage for intake", async () => {
  const requesterId = "discord:100000000000000001";
  const input = {
    environment: "beta",
    requesterId,
    requester: "Synthetic user",
    source: "WEB",
    sourceId: crypto.randomUUID(),
    body: "Synthetic report",
  };
  const wrongStage = await rpc("adapters.scoutIngest", {
    bearer: scoutWebToken,
    input: { ...input, environment: "prod" },
  });
  const wrongChannel = await rpc("adapters.scoutIngest", {
    bearer: scoutWebToken,
    input: { ...input, source: "DISCORD_DM", sourceId: "100000000000000002" },
  });
  expect(wrongStage.status).toBe(403);
  expect(wrongChannel.status).toBe(403);
  const awaitingWorker = await rpc("adapters.scoutIngest", {
    bearer: scoutWebToken,
    input,
  });
  expect(awaitingWorker.status).toBe(503);
  const generic = await rpc("adapters.ingest", {
    bearer: scoutWebToken,
    input: {
      product: "scout",
      channel: "scout-web",
      environment: "beta",
      eventId: "fixture",
      conversationId: requesterId,
      requesterId,
      requester: "Synthetic user",
      title: "Scout support conversation",
      body: "Synthetic report",
    },
  });
  expect(generic.status).toBe(400);
});
