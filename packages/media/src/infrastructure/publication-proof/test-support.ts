import { afterAll, beforeAll, expect } from "vitest";
import { rm } from "node:fs/promises";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { fileFixture } from "#automation/files/test-support.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";

export function publicationProofTestHarness() {
  let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>> | undefined;
  const directories: string[] = [];
  beforeAll(async () => {
    cluster = await startMediaTestPostgres();
  }, 60_000);
  afterAll(async () => {
    if (cluster !== undefined) await cluster.close();
    for (const directory of directories)
      await rm(directory, { recursive: true, force: true });
  });
  const database = () => {
    if (cluster === undefined) throw new Error("Postgres cluster not started");
    return cluster.database;
  };
  async function stageFixture(options: { publish?: boolean } = {}) {
    const db = database();
    const f = await fileFixture(db);
    directories.push(f.directory);
    const acquired = await f.acquisition();
    const files = createMediaFileActivities(f.context);
    expect(await files.inspectAndStageMedia(acquired.input)).toEqual({
      status: "staged",
    });
    if (options.publish === true) {
      expect(await files.promoteMediaFiles(acquired.input)).toEqual({
        status: "published",
      });
    }
    return { db, f, acquired, files };
  }
  return { database, stageFixture };
}
