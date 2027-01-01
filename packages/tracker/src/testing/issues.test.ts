import { Forum } from "#infrastructure/forum.ts";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { cloneTestDatabase } from "#testing/postgres.ts";
import { PrismaUnitOfWork } from "#infrastructure/prisma-unit-of-work.ts";
import { Issues } from "#infrastructure/issues.ts";
import { Collaboration } from "#infrastructure/collaboration.ts";
import { Catalog } from "#infrastructure/catalog.ts";
import { Attachments } from "#infrastructure/attachments.ts";
import {
  CreateIssueSchema,
  IssueListSchema,
  UpdateIssueSchema,
} from "#shared/schema.ts";
import { ActorSchema } from "#shared/actor.ts";
import { appRouter } from "#server/router.ts";
import { createApp } from "#server/app.ts";
import { memoryObjectStore } from "#testing/memory-object-store.ts";
import { createChangeHub } from "#infrastructure/change-hub.ts";
import {
  TrackerIssueRefSchema,
  TrackerSearchResultSchema,
} from "@shepherdjerred/ops-model/support/tracker-issues.ts";

const actor = ActorSchema.parse({
  key: "codex:test-session",
  name: "Codex",
  kind: "agent",
  metadata: { sessionId: "test-session", model: "test" },
});
let suite: Awaited<ReturnType<typeof cloneTestDatabase>>;
let issues: Issues;
let unit: PrismaUnitOfWork;
const create = (title: string, extra: Record<string, unknown> = {}) =>
  issues.create(
    CreateIssueSchema.parse({ actor, teamKey: "AI", title, ...extra }),
    crypto.randomUUID(),
  );
const thresholdVoter = (index: number) => ({
  ...actor,
  key: `codex:threshold-voter-${String(index)}`,
});

beforeAll(async () => {
  suite = await cloneTestDatabase(
    z.url().parse(Bun.env["TRACKER_TEST_ADMIN_URL"]),
  );
  unit = new PrismaUnitOfWork(suite.database);
  issues = new Issues(suite.database, unit);
});
afterAll(async () => {
  await suite.close();
});

it("scopes Support to AI search and creates only once when a reply is lost", async () => {
  const token = "local-support-tracker-issue-test-token";
  const app = createApp({
    issues,
    supportIssuesToken: token,
    attachments: new Attachments(suite.database, unit, memoryObjectStore()),
    collaboration: new Collaboration(suite.database, unit),
    catalog: new Catalog(unit),
    forum: new Forum(suite.database, unit),
    forumEnabled: () => Promise.resolve(false),
    liveUpdatesEnabled: () => Promise.resolve(false),
    attachmentMaxBytes: () => Promise.resolve(1000),
    changes: createChangeHub(suite.url),
  });
  const title = "Synthetic shared engineering symptom";
  const input = {
    id: "SUP-801",
    requestId: crypto.randomUUID(),
    title,
    summary: "The staged filter is missing its default value.",
  };
  const submit = (procedure: string, body: unknown, credential?: string) =>
    app.request(`/trpc/${procedure}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(credential === undefined
          ? {}
          : { Authorization: `Bearer ${credential}` }),
      },
      body: JSON.stringify(body),
    });
  const missing = await submit("supportIssues.create", input);
  const invalid = await submit(
    "supportIssues.create",
    input,
    "wrong-local-token",
  );
  const broader = await submit(
    "issues.create",
    { actor, teamKey: "SJ", title },
    token,
  );
  const otherTeam = await submit(
    "supportIssues.create",
    { ...input, teamKey: "SJ" },
    token,
  );
  expect([
    missing.status,
    invalid.status,
    broader.status,
    otherTeam.status,
  ]).toEqual([403, 401, 403, 400]);

  const [first, replay] = await Promise.all([
    submit("supportIssues.create", input, token),
    submit(
      "supportIssues.create",
      { ...input, requestId: crypto.randomUUID() },
      token,
    ),
  ]);
  expect([first.status, replay.status]).toEqual([200, 200]);
  const createdIssue = z.object({
    result: z.object({ data: TrackerIssueRefSchema }),
  });
  const { id } = createdIssue.parse(await replay.json()).result.data;
  const changed = await submit(
    "supportIssues.create",
    { ...input, summary: "Different reviewed summary" },
    token,
  );
  expect(changed.status).toBe(409);
  const stored = await suite.database.issue.findMany({
    where: { externalRef: "support-case:SUP-801" },
    select: { title: true, description: true, number: true },
  });
  expect(stored).toEqual([
    {
      title,
      description: input.summary,
      number: Number(id.split("-")[1]),
    },
  ]);

  await create(title, { teamKey: "SJ" });
  const query = new URLSearchParams({
    input: JSON.stringify({ query: title }),
  });
  const search = await app.request(`/trpc/supportIssues.search?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(search.status).toBe(200);
  const searched = z.object({
    result: z.object({ data: TrackerSearchResultSchema }),
  });
  expect(searched.parse(await search.json()).result.data.items).toEqual([
    { id, title },
  ]);
});

it("reports only the durable lifecycle of a completed or canceled issue", async () => {
  const caller = appRouter.createCaller({
    issues,
    attachments: new Attachments(suite.database, unit, memoryObjectStore()),
    collaboration: new Collaboration(suite.database, unit),
    catalog: new Catalog(unit),
    requestId: "issue-lifecycle",
    forum: new Forum(suite.database, unit),
    forumEnabled: async () => true,
    liveUpdatesEnabled: async () => false,
  });
  const open = await create("Open Tracker lifecycle");
  const complete = await create("Completed Tracker lifecycle", {
    stateType: "completed",
  });
  const canceled = await create("Canceled Tracker lifecycle", {
    stateType: "canceled",
  });
  expect(
    await caller.issues.lifecycle({ identifier: open.identifier }),
  ).toEqual({ kind: "other" });
  expect(
    await caller.issues.lifecycle({ identifier: complete.identifier }),
  ).toEqual({
    kind: "completed",
    closedAt: complete.completedAt?.toISOString(),
  });
  expect(
    await caller.issues.lifecycle({ identifier: canceled.identifier }),
  ).toEqual({
    kind: "canceled",
    closedAt: canceled.canceledAt?.toISOString(),
  });
  expect(
    await caller.issues.lifecycle({ identifier: "AI-999999999" }),
  ).toBeNull();
});

it("validates raster uploads and removes only staged objects", async () => {
  const store = memoryObjectStore();
  const attachments = new Attachments(suite.database, unit, store);
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4zwAAAAASUVORK5CYII=",
    "base64",
  );
  const file = await attachments.upload(
    new File([bytes], "screenshot.png", { type: "image/png" }),
    actor,
    1024,
    "png",
  );
  expect(file.width).toBe(1);
  expect(file.height).toBe(1);
  const response = await attachments.download(file.id, file.filename);
  expect(response.headers.get("content-disposition")).toMatch(/^inline/u);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(
    new Uint8Array(bytes),
  );
  expect(
    await attachments.cleanupStaged(new Date("2100-01-01"), actor, "cleanup"),
  ).toBe(1);
  expect(
    await suite.database.attachment.findUnique({ where: { id: file.id } }),
  ).toBeNull();
});

it("paginates ranked results and combines filters without putting unprioritized issues first", async () => {
  const catalog = new Catalog(unit);
  await catalog.project(
    { actor, slug: "query-checks", name: "Query checks" },
    true,
    "queries",
  );
  for (const name of ["query-alpha", "query-beta"])
    await catalog.label({ actor, teamKey: "AI", name }, "create", "queries");
  const urgent = await create("Query rank exact", {
    priority: 1,
    projectSlug: "query-checks",
    labels: ["query-alpha", "query-beta"],
  });
  const low = await create("Query rank secondary", {
    priority: 4,
    projectSlug: "query-checks",
    labels: ["query-alpha"],
  });
  const none = await create("Query rank unprioritized", {
    priority: 0,
    projectSlug: "query-checks",
  });
  const first = await issues.list(
    IssueListSchema.parse({
      projectSlug: "query-checks",
      sort: "priority",
      limit: 1,
    }),
  );
  expect(first.items.map((item) => item.id)).toEqual([urgent.id]);
  const second = await issues.list(
    IssueListSchema.parse({
      projectSlug: "query-checks",
      sort: "priority",
      limit: 1,
      cursor: first.nextCursor,
    }),
  );
  expect(second.items.map((item) => item.id)).toEqual([low.id]);
  const last = await issues.list(
    IssueListSchema.parse({
      projectSlug: "query-checks",
      sort: "priority",
      limit: 1,
      cursor: second.nextCursor,
    }),
  );
  expect(last.items.map((item) => item.id)).toEqual([none.id]);
  expect(last.nextCursor).toBeNull();
  const intersection = await issues.list(
    IssueListSchema.parse({ labels: ["query-alpha", "query-beta"] }),
  );
  expect(intersection.items.map((item) => item.id)).toEqual([urgent.id]);
  const search = await issues.search("Query rank exact", "AI", false);
  expect(search.items[0]?.id).toBe(urgent.id);
});

it("accepts exactly one of concurrent saves at the same revision", async () => {
  const issue = await create("Concurrent revisions");
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, index) =>
      issues.update(
        UpdateIssueSchema.parse({
          actor: { ...actor, key: `codex:revision-${String(index)}` },
          identifier: issue.identifier,
          expectedRevision: issue.revision,
          title: `Winner ${String(index)}`,
        }),
        "cas",
      ),
    ),
  );
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(
    9,
  );
});

it("rebalances exhausted board gaps with revision increments and audit events for every affected issue", async () => {
  const first = await create("Rebalance first", { stateType: "unstarted" });
  const last = await create("Rebalance last", { stateType: "unstarted" });
  const moving = await create("Rebalance moving");
  const state = first.state;
  await suite.database.issue.updateMany({
    where: { stateId: state.id },
    data: { archivedAt: new Date() },
  });
  await suite.database.issue.update({
    where: { id: first.id },
    data: { boardOrder: 1, archivedAt: null },
  });
  await suite.database.issue.update({
    where: { id: last.id },
    data: { boardOrder: 1 + 1e-12, archivedAt: null },
  });
  const result = await issues.move(
    {
      actor,
      identifier: moving.identifier,
      stateId: state.id,
      beforeId: first.id,
      afterId: last.id,
      expectedRevision: moving.revision,
    },
    "rebalance",
  );
  expect(result.boardOrder).toBe(1536);
  const events = await suite.database.event.findMany({
    where: { requestId: "rebalance", action: "board-rebalanced" },
  });
  expect(
    events
      .map((event) => event.issueIdentifier)
      .sort((a, b) => String(a).localeCompare(String(b))),
  ).toEqual(
    [first.identifier, last.identifier].sort((a, b) => a.localeCompare(b)),
  );
  const persisted = await issues.byIdentifier(first.identifier);
  expect(persisted.revision).toBe(first.revision + 1);
});

it("allocates 25 distinct contiguous numbers under contention", async () => {
  const team = await suite.database.team.findUniqueOrThrow({
    where: { key: "AI" },
  });
  const created = await Promise.all(
    Array.from({ length: 25 }, (_, index) =>
      create(`Concurrent ${String(index)}`),
    ),
  );
  expect(created.map(({ number }) => number).sort((a, b) => a - b)).toEqual(
    Array.from({ length: 25 }, (_, i) => team.issueCounter + i + 1),
  );
});
it("rolls back the actor, number, issue and audit when a label is invalid", async () => {
  const before = await suite.database.team.findUniqueOrThrow({
    where: { key: "AI" },
  });
  const eventCount = await suite.database.event.count();
  await expect(
    create("Must roll back", {
      actor: { ...actor, key: "codex:rollback" },
      labels: ["missing"],
    }),
  ).rejects.toThrow("Unknown label");
  expect(
    await suite.database.actor.findUnique({
      where: { key: "codex:rollback" },
    }),
  ).toBeNull();
  expect(
    await suite.database.issue.findFirst({
      where: { title: "Must roll back" },
    }),
  ).toBeNull();
  const afterTeam = await suite.database.team.findUniqueOrThrow({
    where: { key: "AI" },
  });
  expect(afterTeam.issueCounter).toBe(before.issueCounter);
  expect(await suite.database.event.count()).toBe(eventCount);
});
it("rejects stale saves without touching actor counts or history", async () => {
  const issue = await create("Revision check");
  const input = UpdateIssueSchema.parse({
    actor,
    identifier: issue.identifier,
    title: "Winner",
    expectedRevision: issue.revision,
  });
  const first = await issues.update(input, "first");
  const before = await suite.database.actor.findUniqueOrThrow({
    where: { key: actor.key },
  });
  await expect(
    issues.update({ ...input, title: "Stale" }, "second"),
  ).rejects.toThrow("This issue changed");
  const after = await issues.byIdentifier(issue.identifier);
  expect(after.title).toBe("Winner");
  expect(first.revision).toBe(issue.revision + 1);
  const afterActor = await suite.database.actor.findUniqueOrThrow({
    where: { key: actor.key },
  });
  expect(afterActor.seenCount).toBe(before.seenCount);
});
it("serializes duplicate votes and removals while preserving the exact count", async () => {
  const issue = await create("Voting contention");
  await Promise.all(
    Array.from({ length: 12 }, () =>
      issues.vote({ actor, identifier: issue.identifier }, false, "vote"),
    ),
  );
  const voted = await issues.byIdentifier(issue.identifier, actor.key);
  expect(voted.voteCount).toBe(1);
  expect(
    await suite.database.event.count({
      where: { issueId: issue.id, entityType: "vote" },
    }),
  ).toBe(1);
  const other = { ...actor, key: "codex:other-session" };
  await Promise.all([
    issues.vote({ actor, identifier: issue.identifier }, true, "remove"),
    issues.vote({ actor: other, identifier: issue.identifier }, false, "other"),
  ]);
  const current = await issues.byIdentifier(issue.identifier, actor.key);
  expect(current.voteCount).toBe(current.votes.length);
  expect(current.voteCount).toBe(1);
  expect(current.viewerVoted).toBe(false);
});
it("finds identifiers, word prefixes and typos through Postgres indexes", async () => {
  const issue = await create("Kubernetes attachment delivery", {
    description: "Streaming screenshots reliably",
  });
  for (const search of [
    issue.identifier.toLowerCase(),
    "Kubern",
    "Kubernets attachment",
    "screensh",
  ]) {
    const found = await issues.list(IssueListSchema.parse({ search }));
    expect(found.items.map(({ id }) => id)).toContain(issue.id);
  }
});
it("moves cards persistently and rejects invalid or cross-team neighbors", async () => {
  const issue = await create("Move a card");
  const state = await suite.database.workflowState.findFirstOrThrow({
    where: { team: { key: "AI" }, type: "started" },
  });
  const moved = await issues.move(
    {
      actor,
      identifier: issue.identifier,
      stateId: state.id,
      expectedRevision: issue.revision,
    },
    "move",
  );
  expect(moved.startedAt).not.toBeNull();
  const persisted = await issues.byIdentifier(issue.identifier);
  expect(persisted.state.id).toBe(state.id);
  await expect(
    issues.move(
      {
        actor,
        identifier: issue.identifier,
        stateId: "team-sj-started",
        expectedRevision: moved.revision,
      },
      "bad",
    ),
  ).rejects.toThrow("Unknown state");
});
it("keeps complete audit snapshots after deleting an issue", async () => {
  const issue = await create("Keep my history");
  const collaboration = new Collaboration(suite.database, unit);
  await collaboration.comment(
    {
      actor,
      identifier: issue.identifier,
      body: "Historical comment",
      attachmentIds: [],
    },
    "comment",
  );
  await issues.delete(
    { actor, identifier: issue.identifier, expectedRevision: issue.revision },
    "delete",
  );
  const events = await suite.database.event.findMany({
    where: { issueIdentifier: issue.identifier },
  });
  expect(events).toHaveLength(3);
  expect(events.every(({ issueId }) => issueId === null)).toBe(true);
  expect(
    JSON.stringify(events.find(({ action }) => action === "deleted")?.before),
  ).toContain("Historical comment");
});
it("enforces team state consistency even outside the API", async () => {
  const issue = await create("Team constraint");
  await expect(
    suite.database.issue.update({
      where: { id: issue.id },
      data: { stateId: "team-sj-started" },
    }),
  ).rejects.toThrow();
});
it("rejects actorless mutations, pauses writes, and round-trips safe attachments", async () => {
  const objects = new Map<string, Uint8Array>();
  const attachments = new Attachments(suite.database, unit, {
    async put(key, stream) {
      objects.set(
        key,
        new Uint8Array(await new Response(stream).arrayBuffer()),
      );
    },
    get(key) {
      const value = objects.get(key);
      if (value === undefined) throw new Error("Missing test object");
      return new Blob([new Uint8Array(value)]).stream();
    },
    async delete(key) {
      objects.delete(key);
    },
  });
  const context = {
    issues,
    attachments,
    collaboration: new Collaboration(suite.database, unit),
    catalog: new Catalog(unit),
    requestId: "test",
    forum: new Forum(suite.database, unit),
    forumEnabled: async () => true,
    liveUpdatesEnabled: async () => false,
  };
  const app = createApp({
    ...context,
    attachments,
    attachmentMaxBytes: async () => 1000,
    changes: createChangeHub(suite.url),
  });
  const missing = await app.request("/trpc/issues.create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ teamKey: "AI", title: "No actor" }),
  });
  expect(missing.status).toBe(400);
  const form = new FormData();
  form.set(
    "file",
    new File(["<script>alert(1)</script>"], "proof.svg", {
      type: "image/svg+xml",
    }),
  );
  const response = await app.request("/api/attachments", {
    method: "POST",
    headers: {
      "X-Tracker-Actor": Buffer.from(JSON.stringify(actor)).toString("base64"),
    },
    body: form,
  });
  expect(response.status).toBe(201);
  const attachment = z
    .object({ url: z.string(), sha256: z.string(), id: z.string() })
    .parse(await response.json());
  const download = await app.request(attachment.url);
  expect(await download.text()).toBe("<script>alert(1)</script>");
  expect(download.headers.get("content-disposition")).toMatch(/^attachment/u);
  expect(download.headers.get("x-content-type-options")).toBe("nosniff");
  expect(attachment.sha256).toHaveLength(64);
  const created = await create("Attachment owner", {
    attachmentIds: [attachment.id],
  });
  const persisted = await issues.byIdentifier(created.identifier);
  expect(persisted.attachments).toHaveLength(1);
  expect(
    await attachments.cleanupStaged(new Date("2100-01-01"), actor, "cleanup"),
  ).toBe(0);
});

it("caches hashed assets forever and revalidates the page that names them", async () => {
  const clientRoot = await mkdtemp(path.join(tmpdir(), "tracker-client-"));
  try {
    await Bun.write(path.join(clientRoot, "index.html"), "<!doctype html>");
    await Bun.write(
      path.join(clientRoot, "assets/index-abc123.js"),
      "export {};",
    );
    const app = createApp({
      issues,
      attachments: new Attachments(suite.database, unit, memoryObjectStore()),
      collaboration: new Collaboration(suite.database, unit),
      catalog: new Catalog(unit),
      attachmentMaxBytes: async () => 1000,
      forum: new Forum(suite.database, unit),
      forumEnabled: async () => true,
      liveUpdatesEnabled: async () => false,
      changes: createChangeHub(suite.url),
      clientRoot,
    });
    const asset = await app.request("/assets/index-abc123.js");
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe("export {};");
    expect(asset.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    for (const route of ["/", "/issues/AI-1", "/board?peek=AI-1"]) {
      const page = await app.request(route);
      expect(page.status).toBe(200);
      expect(await page.text()).toBe("<!doctype html>");
      expect(page.headers.get("cache-control")).toBe("no-cache");
    }
    // A stale chunk name must fail as a missing file, not as the HTML page.
    const stale = await app.request("/assets/index-000000.js");
    expect(stale.status).toBe(404);
    expect(stale.headers.get("cache-control")).toBeNull();
  } finally {
    await rm(clientRoot, { recursive: true, force: true });
  }
});

it("auto-calculates priority from impact and urgency, respects manual pins, and exposes grooming fields on children", async () => {
  const untriaged = await create("Grooming untriaged");
  expect(untriaged).toMatchObject({
    priority: 0,
    priorityManual: false,
    urgency: null,
    impact: null,
    effort: null,
  });

  const autoUrgent = await create("Grooming auto urgent", {
    impact: "high",
    urgency: "high",
    effort: "m",
  });
  expect(autoUrgent).toMatchObject({
    priority: 1,
    priorityManual: false,
    impact: "high",
    urgency: "high",
    effort: "m",
  });

  const pinned = await create("Grooming explicit pin", {
    priority: 4,
    impact: "high",
    urgency: "high",
    effort: "l",
  });
  expect(pinned).toMatchObject({
    priority: 4,
    priorityManual: true,
    impact: "high",
    urgency: "high",
    effort: "l",
  });

  const child = await create("Grooming child", {
    parentIdentifier: autoUrgent.identifier,
    impact: "medium",
    urgency: "high",
    effort: "xs",
  });
  const detail = await issues.byIdentifier(autoUrgent.identifier);
  expect(detail.children).toEqual([
    expect.objectContaining({
      identifier: child.identifier,
      priority: 2,
      priorityManual: false,
      urgency: "high",
      impact: "medium",
      effort: "xs",
    }),
  ]);

  // Updating urgency on an unpinned issue recomputes priority automatically.
  const lowered = await issues.update(
    UpdateIssueSchema.parse({
      actor,
      identifier: autoUrgent.identifier,
      urgency: "low",
      effort: "xl",
    }),
    "grooming-lower",
  );
  expect(lowered).toMatchObject({
    priority: 3,
    priorityManual: false,
    impact: "high",
    urgency: "low",
    effort: "xl",
  });

  // Pinning priority preserves it across subsequent impact/urgency edits.
  const manuallyPinned = await issues.update(
    UpdateIssueSchema.parse({
      actor,
      identifier: autoUrgent.identifier,
      priority: 1,
    }),
    "grooming-pin",
  );
  expect(manuallyPinned).toMatchObject({
    priority: 1,
    priorityManual: true,
  });

  const editedWhilePinned = await issues.update(
    UpdateIssueSchema.parse({
      actor,
      identifier: autoUrgent.identifier,
      impact: "low",
      urgency: "low",
    }),
    "grooming-pinned-edit",
  );
  expect(editedWhilePinned).toMatchObject({
    priority: 1,
    priorityManual: true,
    impact: "low",
    urgency: "low",
  });

  // Resetting priorityManual: false recomputes from current impact + urgency.
  const unpinned = await issues.update(
    UpdateIssueSchema.parse({
      actor,
      identifier: autoUrgent.identifier,
      priorityManual: false,
    }),
    "grooming-unpin",
  );
  expect(unpinned).toMatchObject({
    priority: 4,
    priorityManual: false,
    impact: "low",
    urgency: "low",
  });

  // Clearing both impact and urgency resets unpinned priority to 0.
  const cleared = await issues.update(
    UpdateIssueSchema.parse({
      actor,
      identifier: autoUrgent.identifier,
      impact: null,
      urgency: null,
      effort: null,
    }),
    "grooming-clear",
  );
  expect(cleared).toMatchObject({
    priority: 0,
    priorityManual: false,
    impact: null,
    urgency: null,
    effort: null,
  });
});

it("promotes and demotes unpinned issues across the 8-vote and 25-vote thresholds while leaving pinned and untriaged issues unchanged", async () => {
  const caller = appRouter.createCaller({
    issues,
    attachments: new Attachments(suite.database, unit, memoryObjectStore()),
    collaboration: new Collaboration(suite.database, unit),
    catalog: new Catalog(unit),
    requestId: "vote-thresholds",
    forum: new Forum(suite.database, unit),
    forumEnabled: async () => true,
    liveUpdatesEnabled: async () => false,
  });
  const unpinned = await create("Vote threshold unpinned", {
    impact: "low",
    urgency: "low",
  });
  const pinned = await create("Vote threshold pinned", {
    priority: 4,
    impact: "low",
    urgency: "low",
  });
  const untriaged = await create("Vote threshold untriaged");
  expect(unpinned.priority).toBe(4);
  expect(pinned).toMatchObject({ priority: 4, priorityManual: true });
  expect(untriaged.priority).toBe(0);

  const castForAll = async (fromIndex: number, toExclusive: number) => {
    for (let index = fromIndex; index < toExclusive; index += 1) {
      for (const identifier of [
        unpinned.identifier,
        pinned.identifier,
        untriaged.identifier,
      ]) {
        await caller.votes.cast({
          actor: thresholdVoter(index),
          identifier,
        });
      }
    }
  };

  await castForAll(0, 2);
  expect(await issues.byIdentifier(unpinned.identifier)).toMatchObject({
    voteCount: 2,
    priority: 4,
  });
  expect(await issues.byIdentifier(untriaged.identifier)).toMatchObject({
    voteCount: 2,
    priority: 0,
  });

  // 3rd vote boosts low/low from 4 -> 3 (Medium) and self-escalates untriaged from 0 -> 3.
  await castForAll(2, 7);
  expect(await issues.byIdentifier(unpinned.identifier)).toMatchObject({
    voteCount: 7,
    priority: 3,
    priorityManual: false,
  });
  expect(await issues.byIdentifier(untriaged.identifier)).toMatchObject({
    voteCount: 7,
    priority: 3,
    priorityManual: false,
  });

  // 8th vote promotes both unpinned low/low and untriaged to High (2); pinned stays 4.
  await castForAll(7, 8);
  expect(await issues.byIdentifier(unpinned.identifier)).toMatchObject({
    voteCount: 8,
    priority: 2,
    priorityManual: false,
  });
  expect(await issues.byIdentifier(pinned.identifier)).toMatchObject({
    voteCount: 8,
    priority: 4,
    priorityManual: true,
  });
  expect(await issues.byIdentifier(untriaged.identifier)).toMatchObject({
    voteCount: 8,
    priority: 2,
    priorityManual: false,
  });

  // Removing the 8th vote drops unpinned priority back to Medium (3).
  await caller.votes.remove({
    actor: thresholdVoter(7),
    identifier: unpinned.identifier,
  });
  expect(await issues.byIdentifier(unpinned.identifier)).toMatchObject({
    voteCount: 7,
    priority: 3,
    priorityManual: false,
  });

  // Reaching 20 votes promotes unpinned priority to Urgent (1), and removing 20th returns to High (2).
  for (let index = 7; index < 20; index += 1) {
    await caller.votes.cast({
      actor: thresholdVoter(index),
      identifier: unpinned.identifier,
    });
  }
  expect(await issues.byIdentifier(unpinned.identifier)).toMatchObject({
    voteCount: 20,
    priority: 1,
    priorityManual: false,
  });
  await caller.votes.remove({
    actor: thresholdVoter(19),
    identifier: unpinned.identifier,
  });
  expect(await issues.byIdentifier(unpinned.identifier)).toMatchObject({
    voteCount: 19,
    priority: 2,
    priorityManual: false,
  });
});

it("migration 20261120000000_vote_boosted_priority backfills stale unpinned rows without touching pinned ones", async () => {
  const medVoted = await create("Backfill med 6 votes", {
    impact: "medium",
    urgency: "medium",
  });
  const untriagedVoted = await create("Backfill untriaged 5 votes");
  const pinnedLow = await create("Backfill pinned low 12 votes", {
    impact: "low",
    urgency: "low",
    priority: 4,
  });

  // Simulate pre-migration state where voteCount was populated before curve refinement.
  await suite.database.issue.update({
    where: { id: medVoted.id },
    data: { voteCount: 6, priority: 3, priorityManual: false },
  });
  await suite.database.issue.update({
    where: { id: untriagedVoted.id },
    data: { voteCount: 5, priority: 0, priorityManual: false },
  });
  await suite.database.issue.update({
    where: { id: pinnedLow.id },
    data: { voteCount: 12, priority: 4, priorityManual: true },
  });

  const sql = await readFile(
    path.resolve(
      import.meta.dirname,
      "../../prisma/migrations/20261120000000_vote_boosted_priority/migration.sql",
    ),
    "utf8",
  );
  await suite.database.$executeRawUnsafe(sql);

  expect(await issues.byIdentifier(medVoted.identifier)).toMatchObject({
    priority: 2,
    priorityManual: false,
  });
  expect(await issues.byIdentifier(untriagedVoted.identifier)).toMatchObject({
    priority: 3,
    priorityManual: false,
  });
  expect(await issues.byIdentifier(pinnedLow.identifier)).toMatchObject({
    priority: 4,
    priorityManual: true,
  });
});

it("persists, updates, clears, and promotes native issue kind", async () => {
  const created = await create("Kind bug", { kind: "bug" });
  expect(created.kind).toBe("bug");

  const updated = await issues.update(
    UpdateIssueSchema.parse({
      actor,
      identifier: created.identifier,
      kind: "ops",
      expectedRevision: created.revision,
    }),
    crypto.randomUUID(),
  );
  expect(updated.kind).toBe("ops");

  const cleared = await issues.update(
    UpdateIssueSchema.parse({
      actor,
      identifier: created.identifier,
      kind: null,
      expectedRevision: updated.revision,
    }),
    crypto.randomUUID(),
  );
  expect(cleared.kind).toBeNull();

  const forum = new Forum(suite.database, unit);
  const post = await forum.create(
    {
      actor,
      kind: "discussion",
      title: "Promote with kind",
      body: "Testing promote kind.",
    },
    crypto.randomUUID(),
  );
  const promoted = await forum.promoteToIssue(
    {
      actor,
      id: post.identifier,
      teamKey: "AI",
      kind: "research",
    },
    crypto.randomUUID(),
  );
  expect(promoted.issue.kind).toBe("research");
});
