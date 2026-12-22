import { expect, test } from "vitest";
import { access } from "node:fs/promises";
import path from "node:path";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import { FilePlanSchema } from "#automation/files/types.ts";
import { filePostgresTestHarness } from "#automation/files/fixtures/test-harness.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import { mappedPublicationFixture } from "./test-fixture.ts";
import { PrismaMediaCommands } from "#infrastructure/commands.ts";

const cluster = filePostgresTestHarness();

async function stagedFixture() {
  const f = await mappedPublicationFixture(cluster.database);
  cluster.trackDirectory(f.directory);
  const acquired = await f.acquisition();
  const activities = createMediaFileActivities(f.context);
  expect(await activities.inspectAndStageMedia(acquired.input)).toEqual({
    status: "staged",
  });
  const attempt = await cluster.database.acquisitionAttempt.findUniqueOrThrow({
    where: { id: acquired.attempt.id },
  });
  return {
    ...f,
    acquired,
    activities,
    attempt,
    plan: FilePlanSchema.parse(attempt.filePlan),
  };
}

async function unpublished(f: Awaited<ReturnType<typeof stagedFixture>>) {
  expect(
    await cluster.database.libraryAsset.count({
      where: { coverage: { some: { mediaId: f.media.id } } },
    }),
  ).toBe(0);
  for (const entry of f.plan)
    await expect(
      access(path.join(f.roots.library, entry.libraryPath)),
    ).rejects.toThrow();
  const current = await cluster.database.acquisitionAttempt.findUniqueOrThrow({
    where: { id: f.attempt.id },
  });
  expect(current.filePlan).toEqual(f.attempt.filePlan);
}

test.each(["generation", "claim"])(
  "a %s change committed between intent and effects cannot use earlier transaction authority",
  async (change) => {
    const db = cluster.database;
    const f = await stagedFixture();
    let changed = false;
    f.context.checkpoint = async (phase) => {
      if (phase !== "publication-intent-committed") return;
      const transition = await db.mediaPublicationTransition.findUniqueOrThrow({
        where: { attemptId: f.attempt.id },
      });
      expect(transition.outcome).toBeNull();
      if (change === "claim") {
        const request = await db.mediaRequest.findUniqueOrThrow({
          where: { id: f.request.id },
        });
        await new PrismaMediaCommands(db, { keepDays: 30 }).cancelRequest(
          { ...f.user, role: "member" },
          crypto.randomUUID(),
          request.id,
          request.version,
        );
      } else
        await db.$transaction(async (tx) => {
          await lockDefaultScopes(tx, [defaultScope(f.media.id)], {
            createMissing: false,
          });
          await tx.mediaIntent.update({
            where: targetWhere(defaultScope(f.media.id)),
            data: { generation: { increment: 1 } },
          });
        });
      changed = true;
    };
    expect(await f.activities.promoteMediaFiles(f.acquired.input)).toEqual(
      change === "generation"
        ? { status: "obsolete", reason: "intent_obsolete" }
        : { status: "blocked", reason: "acquisition_sponsor_changed" },
    );
    expect(changed).toBe(true);
    await unpublished(f);
  },
);
