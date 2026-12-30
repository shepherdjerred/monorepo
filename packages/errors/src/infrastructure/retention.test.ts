import { describe, expect, it } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";
import { CANONICAL_PROJECTS } from "#infrastructure/seed-projects.ts";
import { RetentionPolicyInputSchema } from "#shared/contract.ts";

const NOW = new Date("2026-12-30T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}

async function seedIssue(
  repo: ReturnType<typeof createInMemoryErrorsRepository>,
  options: {
    readonly projectId?: number;
    readonly eventId: string;
    readonly type: string;
    readonly value: string;
    readonly timestamp: Date;
    readonly extraEvents?: number;
  },
): Promise<string> {
  const projectId = options.projectId ?? 1;
  const project = CANONICAL_PROJECTS.find((p) => p.id === projectId);
  if (project === undefined) {
    throw new Error(`Missing canonical project ${String(projectId)}`);
  }
  const result = await repo.ingestEvent({
    projectId: project.id,
    publicKey: project.publicKey,
    normalizedEvent: normalizeSentryEventPayload({
      event_id: options.eventId,
      timestamp: options.timestamp.toISOString(),
      exception: {
        values: [{ type: options.type, value: options.value }],
      },
    }),
  });
  if (result.status !== "accepted") {
    throw new Error(`Expected accepted event, got ${result.status}`);
  }
  const extra = options.extraEvents ?? 0;
  for (let i = 1; i <= extra; i += 1) {
    const extraId = `${options.eventId.slice(0, 28)}${String(i).padStart(4, "0")}`;
    await repo.ingestEvent({
      projectId: project.id,
      publicKey: project.publicKey,
      normalizedEvent: normalizeSentryEventPayload({
        event_id: extraId,
        timestamp: options.timestamp.toISOString(),
        exception: {
          values: [{ type: options.type, value: options.value }],
        },
      }),
    });
  }
  return result.issueId;
}

describe("errors retention policy", () => {
  it("defaults to dryRun: true and reports eligible counts without deleting", async () => {
    const repo = createInMemoryErrorsRepository({ now: () => NOW });
    await repo.seedCanonicalProjects();

    const oldResolved = await seedIssue(repo, {
      eventId: "11111111111111111111111111111111",
      type: "Error",
      value: "old resolved issue",
      timestamp: daysAgo(120),
      extraEvents: 2,
    });
    await repo.updateIssueState(oldResolved, { state: "RESOLVED" });

    const parsedDefaults = RetentionPolicyInputSchema.parse({});
    expect(parsedDefaults.dryRun).toBe(true);
    expect(parsedDefaults.retentionDays).toBe(90);
    expect(parsedDefaults.batchSize).toBe(100);

    const dryRun = await repo.runRetention(parsedDefaults);
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.eligibleIssueCount).toBe(1);
    expect(dryRun.eligibleEventCount).toBe(3);
    expect(dryRun.deletedIssueCount).toBe(0);
    expect(dryRun.deletedEventCount).toBe(0);
    expect(dryRun.sampleIssueIds).toEqual([oldResolved]);
    expect(dryRun.hasMore).toBe(false);

    // Nothing was deleted in dry-run mode.
    expect(await repo.getIssue(oldResolved)).not.toBeNull();
    const project = await repo.getProject(1);
    expect(project?.storedEventCount).toBe(3);
  });

  it("never deletes open issues, tracker-linked issues, externally excluded issues, or recent issues", async () => {
    const repo = createInMemoryErrorsRepository({ now: () => NOW });
    await repo.seedCanonicalProjects();

    // 1. Old OPEN issue -> must NOT be deleted.
    const oldOpen = await seedIssue(repo, {
      eventId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      type: "TypeError",
      value: "old open issue",
      timestamp: daysAgo(200),
    });

    // 2. Old RESOLVED issue linked to Tracker -> must NOT be deleted.
    const oldTrackerLinked = await seedIssue(repo, {
      eventId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      type: "RangeError",
      value: "old tracker-linked issue",
      timestamp: daysAgo(200),
    });
    await repo.updateIssueState(oldTrackerLinked, { state: "RESOLVED" });
    await repo.setTrackerIssue(oldTrackerLinked, "AI-4242");

    // 3. Old MUTED issue excluded via excludeIssueIds (e.g. incident-linked) -> must NOT be deleted.
    const oldIncidentExcluded = await seedIssue(repo, {
      eventId: "cccccccccccccccccccccccccccccccc",
      type: "SyntaxError",
      value: "old incident-linked issue",
      timestamp: daysAgo(200),
    });
    await repo.updateIssueState(oldIncidentExcluded, { state: "MUTED" });

    // 4. Recent RESOLVED issue (within 90 days) -> must NOT be deleted.
    const recentResolved = await seedIssue(repo, {
      eventId: "dddddddddddddddddddddddddddddddd",
      type: "ReferenceError",
      value: "recent resolved issue",
      timestamp: daysAgo(30),
    });
    await repo.updateIssueState(recentResolved, { state: "RESOLVED" });

    // 5. Old RESOLVED unlinked issue -> eligible!
    const eligibleResolved = await seedIssue(repo, {
      eventId: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      type: "EvalError",
      value: "eligible resolved issue",
      timestamp: daysAgo(150),
      extraEvents: 1,
    });
    await repo.updateIssueState(eligibleResolved, { state: "RESOLVED" });

    // 6. Old MUTED unlinked issue -> eligible!
    const eligibleMuted = await seedIssue(repo, {
      eventId: "ffffffffffffffffffffffffffffffff",
      type: "URIError",
      value: "eligible muted issue",
      timestamp: daysAgo(120),
    });
    await repo.updateIssueState(eligibleMuted, { state: "MUTED" });

    const result = await repo.runRetention(
      RetentionPolicyInputSchema.parse({
        dryRun: false,
        retentionDays: 90,
        batchSize: 50,
        excludeIssueIds: [oldIncidentExcluded],
      }),
    );

    expect(result.dryRun).toBe(false);
    expect(result.eligibleIssueCount).toBe(2);
    expect(result.deletedIssueCount).toBe(2);
    expect(result.deletedEventCount).toBe(3);
    expect(result.sampleIssueIds).toEqual([eligibleResolved, eligibleMuted]);
    expect(result.hasMore).toBe(false);

    // Protected records remain intact.
    expect(await repo.getIssue(oldOpen)).not.toBeNull();
    expect(await repo.getIssue(oldTrackerLinked)).not.toBeNull();
    expect(await repo.getIssue(oldIncidentExcluded)).not.toBeNull();
    expect(await repo.getIssue(recentResolved)).not.toBeNull();

    // Eligible records were removed and storedEventCount was decremented.
    expect(await repo.getIssue(eligibleResolved)).toBeNull();
    expect(await repo.getIssue(eligibleMuted)).toBeNull();
    const project = await repo.getProject(1);
    expect(project?.storedEventCount).toBe(4);
    expect(project?.digestedEventCount).toBe(7);
  });

  it("caps deletions by batchSize, signals hasMore, and drains deterministically oldest-first", async () => {
    const repo = createInMemoryErrorsRepository({ now: () => NOW });
    await repo.seedCanonicalProjects();

    const oldest = await seedIssue(repo, {
      eventId: "21111111111111111111111111111111",
      type: "Error",
      value: "issue 1 oldest",
      timestamp: daysAgo(180),
    });
    const middle = await seedIssue(repo, {
      eventId: "22222222222222222222222222222222",
      type: "Error",
      value: "issue 2 middle",
      timestamp: daysAgo(150),
    });
    const newestEligible = await seedIssue(repo, {
      eventId: "23333333333333333333333333333333",
      type: "Error",
      value: "issue 3 newest eligible",
      timestamp: daysAgo(120),
    });

    for (const id of [oldest, middle, newestEligible]) {
      await repo.updateIssueState(id, { state: "RESOLVED" });
    }

    // Dry-run with batchSize: 2 reports all 3 eligible and hasMore: true.
    const preview = await repo.runRetention(
      RetentionPolicyInputSchema.parse({
        dryRun: true,
        retentionDays: 90,
        batchSize: 2,
      }),
    );
    expect(preview.eligibleIssueCount).toBe(3);
    expect(preview.deletedIssueCount).toBe(0);
    expect(preview.sampleIssueIds).toEqual([oldest, middle]);
    expect(preview.hasMore).toBe(true);

    // First live batch deletes only 2 oldest and reports hasMore: true.
    const batch1 = await repo.runRetention(
      RetentionPolicyInputSchema.parse({
        dryRun: false,
        retentionDays: 90,
        batchSize: 2,
      }),
    );
    expect(batch1.eligibleIssueCount).toBe(3);
    expect(batch1.deletedIssueCount).toBe(2);
    expect(batch1.deletedEventCount).toBe(2);
    expect(batch1.sampleIssueIds).toEqual([oldest, middle]);
    expect(batch1.hasMore).toBe(true);
    expect(await repo.getIssue(oldest)).toBeNull();
    expect(await repo.getIssue(middle)).toBeNull();
    expect(await repo.getIssue(newestEligible)).not.toBeNull();

    // Second live batch drains the remaining 1 and reports hasMore: false.
    const batch2 = await repo.runRetention(
      RetentionPolicyInputSchema.parse({
        dryRun: false,
        retentionDays: 90,
        batchSize: 2,
      }),
    );
    expect(batch2.eligibleIssueCount).toBe(1);
    expect(batch2.deletedIssueCount).toBe(1);
    expect(batch2.deletedEventCount).toBe(1);
    expect(batch2.sampleIssueIds).toEqual([newestEligible]);
    expect(batch2.hasMore).toBe(false);
    expect(await repo.getIssue(newestEligible)).toBeNull();
  });

  it("scopes retention to a single project when project filter is provided", async () => {
    const repo = createInMemoryErrorsRepository({ now: () => NOW });
    await repo.seedCanonicalProjects();

    const p1Issue = await seedIssue(repo, {
      projectId: 1,
      eventId: "31111111111111111111111111111111",
      type: "Error",
      value: "project 1 old issue",
      timestamp: daysAgo(120),
    });
    const p2Issue = await seedIssue(repo, {
      projectId: 2,
      eventId: "32222222222222222222222222222222",
      type: "Error",
      value: "project 2 old issue",
      timestamp: daysAgo(120),
    });
    await repo.updateIssueState(p1Issue, { state: "RESOLVED" });
    await repo.updateIssueState(p2Issue, { state: "RESOLVED" });

    const p1Slug = CANONICAL_PROJECTS[0]?.slug ?? "scout-for-lol";
    const result = await repo.runRetention(
      RetentionPolicyInputSchema.parse({
        dryRun: false,
        retentionDays: 90,
        project: p1Slug,
      }),
    );
    expect(result.deletedIssueCount).toBe(1);
    expect(await repo.getIssue(p1Issue)).toBeNull();
    expect(await repo.getIssue(p2Issue)).not.toBeNull();
  });
});
