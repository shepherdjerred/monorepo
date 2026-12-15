import { z } from "zod";
import { createDatabase } from "#infrastructure/database.ts";
import { requireStorageAuthority } from "#infrastructure/handoff/storage.ts";
import { createNativeQuarantineFileActivities } from "#automation/native-quarantine/activities.ts";
import {
  CrashFixtureBaseShape,
  readCrashFixtureConfig,
  verifyCrashFixtureExclusion,
  type CrashFixtureRoot,
} from "#automation/native-archive/fixtures/crash-config.ts";

const config = await readCrashFixtureConfig(
  z.strictObject({
    ...CrashFixtureBaseShape,
    serverMachineId: z.string().min(1),
    input: z.strictObject({
      continuationId: z.uuid(),
      operationId: z.uuid(),
      mediaId: z.uuid(),
      generation: z.int(),
    }),
  }),
);
const db = createDatabase(config.databaseUrl);
const canonicalRoot = (root: Pick<CrashFixtureRoot, "library">) =>
  root.library === config.roots.movies.library ? "/data/movies" : "/data/tv";
const activities = createNativeQuarantineFileActivities({
  workerPodUid: config.workerPodUid,
  files: {
    db,
    roots: config.roots,
    plexAccess: (sectionType) =>
      Promise.resolve({
        serverMachineId: config.serverMachineId,
        sectionId: sectionType === "movie" ? "1" : "2",
        sectionType,
      }),
    enabled: {
      acquisition: () => Promise.resolve(true),
      quarantine: () => Promise.resolve(false),
      purge: () => Promise.resolve(false),
    },
    verifyStorageAuthority: (root) =>
      requireStorageAuthority(db, canonicalRoot(root), config.workerPodUid),
    verifyPlexExclusion: async (root) => {
      const library = canonicalRoot(root);
      await verifyCrashFixtureExclusion(
        db,
        root,
        { library, control: `${library}/.media-control` },
        "Synthetic crash exclusion marker changed",
      );
    },
    checkpoint: (phase) => {
      if (phase === config.phase) process.kill(process.pid, "SIGKILL");
      return Promise.resolve();
    },
  },
});
await activities.restoreNativeQuarantineFiles(config.input);
throw new Error("Crash fixture did not reach requested checkpoint");
