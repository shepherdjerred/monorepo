import { z } from "zod";
import { createDatabase } from "#infrastructure/database.ts";
import { requireStorageAuthority } from "#infrastructure/handoff/storage.ts";
import { CleanupNativeArchiveInputSchema } from "#shared/native-recovery/archive.ts";
import { createNativeArchiveFileActivities } from "#automation/native-archive/activities.ts";
import {
  CrashFixtureBaseShape,
  readCrashFixtureConfig,
  verifyCrashFixtureExclusion,
  type CrashFixtureRoot,
} from "./crash-config.ts";

const config = await readCrashFixtureConfig(
  z.strictObject({
    ...CrashFixtureBaseShape,
    serverMachineId: z.string().min(1),
    input: CleanupNativeArchiveInputSchema,
  }),
);
const db = createDatabase(config.databaseUrl);
const canonical = (root: Pick<CrashFixtureRoot, "library">) =>
  root.library === config.roots.movies.library ? "/data/movies" : "/data/tv";
const observed = { wall: Date.now(), monotonic: performance.now() };
const deadline = observed.monotonic + 30_000;
const expiresAtMs = observed.wall + 30_000;
const execution = () => ({
  observed,
  expiresAtMs,
  signal: new AbortController().signal,
  assertActive: () => {
    if (performance.now() >= deadline || Date.now() >= expiresAtMs)
      throw new Error("Crash fixture deadline exceeded");
  },
  checkpoint: () => Promise.resolve(),
});
const activities = createNativeArchiveFileActivities(
  {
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
        acquisition: () => Promise.resolve(false),
        quarantine: () => Promise.resolve(false),
        purge: () => Promise.resolve(true),
      },
      verifyStorageAuthority: (root) =>
        requireStorageAuthority(db, canonical(root), config.workerPodUid),
      verifyPlexExclusion: async (root) => {
        const library = canonical(root);
        await verifyCrashFixtureExclusion(
          db,
          root,
          { library, control: `${library}/.media-control` },
          "Crash fixture marker changed",
        );
      },
      checkpoint: (phase) => {
        if (phase === config.phase) process.kill(process.pid, "SIGKILL");
        return Promise.resolve();
      },
    },
  },
  execution,
);
await activities.cleanupNativeArchiveFiles(config.input);
throw new Error("Crash fixture did not reach requested exact checkpoint");
