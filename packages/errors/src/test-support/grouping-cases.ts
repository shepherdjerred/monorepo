import { expect } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import type { ErrorsRepository } from "#infrastructure/repository-types.ts";

const ZONE_A = "33333333-3333-4333-8333-333333333333";
const ZONE_B = "44444444-4444-4444-8444-444444444444";

/**
 * What grouped `TimeoutError: Zone "a" failed` and its "b" twin while each name
 * made its own issue: sha256 of the type, a NUL and the message.
 */
const EXISTING_ISSUES = [
  {
    id: ZONE_A,
    zone: "a",
    state: "MUTED",
    fingerprint:
      "24fa0bb0d9d9fa572add0353edae27164cebe7fa7b9e52eb9f345a34af73efca",
  },
  {
    id: ZONE_B,
    zone: "b",
    state: "OPEN",
    fingerprint:
      "157ece550ddf75510f93ed5f4837857a3d4e558bf7a05f9f9edd4634714e3516",
  },
] as const;

type Project = { readonly id: number; readonly publicKey: string };

function ingestZone(
  repo: ErrorsRepository,
  project: Project,
  zone: string,
  type = "TimeoutError",
) {
  return repo.ingestEvent({
    projectId: project.id,
    publicKey: project.publicKey,
    normalizedEvent: normalizeSentryEventPayload({
      event_id: crypto.randomUUID().replaceAll("-", ""),
      exception: { values: [{ type, value: `Zone "${zone}" failed` }] },
      tags: { operation: "syncZones" },
    }),
  });
}

/** Issues from before a grouping change keep their events, state and count. */
export async function expectExistingIssuesKeepTheirEvents(
  repo: ErrorsRepository,
  project: Project,
): Promise<void> {
  const seenAt = new Date("2026-12-24T00:00:00Z");
  for (const { id, zone, state, fingerprint } of EXISTING_ISSUES) {
    await repo.upsertImportedIssue({
      id,
      projectId: project.id,
      type: "TimeoutError",
      value: `Zone "${zone}" failed`,
      transaction: "",
      level: "error",
      state,
      digestedEventCount: 1,
      storedEventCount: 1,
      firstSeen: seenAt,
      lastSeen: seenAt,
    });
    await repo.insertImportedEvent({
      id: crypto.randomUUID(),
      eventId: `before-${zone}`,
      issueId: id,
      projectId: project.id,
      timestamp: seenAt,
      ingestedAt: seenAt,
      release: null,
      environment: null,
      platform: null,
      level: "error",
      transaction: "",
      data: {},
      stacktraceMd: "",
      computedFingerprint: fingerprint,
    });
  }

  const before = await repo.getIssue(ZONE_A);

  // "c" is new: it joins the first issue that took the shared pattern.
  for (const [zone, issueId] of [
    ["a", ZONE_A],
    ["b", ZONE_B],
    ["a", ZONE_A],
    ["b", ZONE_B],
    ["c", ZONE_A],
  ] as const) {
    expect(await ingestZone(repo, project, zone)).toMatchObject({
      status: "accepted",
      issueId,
      isNewIssue: false,
      regressed: false,
      outboxId: null,
    });
  }
  const muted = await repo.getIssue(ZONE_A);
  expect(muted).toMatchObject({ state: "MUTED", digestedEventCount: 4 });
  const known = before?.fingerprints ?? [];
  expect(muted?.fingerprints).toEqual([...known, expect.any(String)]);
}

/** Events that start a group at the same moment make one issue, and none fail. */
export async function expectOneIssueFromConcurrentFirstEvents(
  repo: ErrorsRepository,
  project: Project,
): Promise<void> {
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      ingestZone(repo, project, String(index), "ConcurrentError"),
    ),
  );
  const accepted = results.flatMap((result) =>
    result.status === "accepted" ? [result] : [],
  );
  expect(accepted).toHaveLength(8);
  expect(new Set(accepted.map((result) => result.issueId)).size).toBe(1);
  expect(accepted.filter((result) => result.isNewIssue)).toHaveLength(1);
}
