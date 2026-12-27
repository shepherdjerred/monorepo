import { expect, it } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";
import {
  expectExistingIssuesKeepTheirEvents,
  expectOneIssueFromConcurrentFirstEvents,
} from "#test-support/grouping-cases.ts";

const PROJECT = {
  id: 101,
  slug: "tracker",
  name: "Tracker",
  publicKey: "test-key",
};

async function setup() {
  const repo = createInMemoryErrorsRepository();
  await repo.seedCanonicalProjects([PROJECT]);
  const ingest = (payload: Record<string, unknown>) =>
    repo.ingestEvent({
      projectId: PROJECT.id,
      publicKey: PROJECT.publicKey,
      normalizedEvent: normalizeSentryEventPayload(payload),
    });
  return { repo, ingest };
}

it("keeps the 200 newest events of an issue", async () => {
  const { repo, ingest } = await setup();
  for (let index = 1; index <= 205; index += 1) {
    await ingest({
      event_id: `event-${String(index)}`,
      timestamp: new Date(Date.UTC(2026, 11, 25) + index * 1000).toISOString(),
      message: "disk full",
    });
  }
  const issues = await repo.listIssues({
    sort: "last_seen",
    order: "desc",
    limit: 50,
  });
  const issue = issues.items[0];
  if (issue === undefined) throw new Error("Issue missing");
  expect(issue).toMatchObject({
    digestedEventCount: 205,
    storedEventCount: 200,
  });
  const events = await repo.listEvents(issue.id, { limit: 200 });
  expect(events?.items).toHaveLength(200);
  expect(events?.items[0]?.eventId).toBe("event-205");
  expect(events?.items.at(-1)?.eventId).toBe("event-6");
});

it("returns an event's work and links by either ID and in its issue", async () => {
  const { repo, ingest } = await setup();
  const result = await ingest({
    event_id: "event-1",
    message: "disk full",
    release: "1030800",
    tags: { method: "POST", route: "/save", operation: "save" },
  });
  if (result.status !== "accepted") throw new Error("Event refused");
  const byEventId = await repo.getEvent("event-1");
  expect(byEventId).toMatchObject({
    requestLine: "POST /save",
    operation: "save",
    links: [{ kind: "logs" }, { kind: "release" }],
  });
  expect(await repo.getEvent(byEventId?.id ?? "")).toEqual(byEventId);
  const issue = await repo.getIssue(result.issueId);
  expect(issue?.latestEvent).toEqual(byEventId);
});

it("keeps existing issues whole when their grouping changes", async () => {
  const { repo } = await setup();
  await expectExistingIssuesKeepTheirEvents(repo, PROJECT);
});

it("makes one issue from first events that arrive together", async () => {
  const { repo } = await setup();
  await expectOneIssueFromConcurrentFirstEvents(repo, PROJECT);
});
