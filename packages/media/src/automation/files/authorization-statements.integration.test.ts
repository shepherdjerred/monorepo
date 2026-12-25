import { rm } from "node:fs/promises";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { statementCounter } from "#infrastructure/statement-count.test-support.ts";
import { seasonPublicationFixture } from "#automation/publication-proof/season-fixture.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { assertAcquisition } from "./guards.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
beforeAll(async () => {
  cluster = await startMediaTestPostgres();
}, 60_000);
afterAll(async () => {
  await cluster.close();
});

test("authorizing an acquisition sends the same number of statements for 2 and 18 episodes", async () => {
  const season = await seasonPublicationFixture(cluster.database, 20);
  const statements = statementCounter(cluster.url);
  try {
    const authorize = async (mediaIds: readonly string[]) => {
      const { attempt } = await season.acquisition(undefined, mediaIds);
      expect(attempt.mediaIds).toHaveLength(mediaIds.length);
      return statements.count(async (tx) => {
        await lockAcquisitionMedia(tx, attempt.mediaIds);
        await assertAcquisition(tx, attempt.id, {
          serverMachineId: season.context.serverMachineId,
        });
      });
    };
    const small = await authorize(season.mediaIds.slice(0, 2));
    const large = await authorize(season.mediaIds.slice(2));
    expect(small).toBeGreaterThan(0);
    expect(large).toBe(small);
  } finally {
    await statements.close();
    await rm(season.directory, { recursive: true, force: true });
  }
});
