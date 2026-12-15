import path from "node:path";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import { requirePlexExclusionDatabaseProof } from "#automation/plex-exclusion/proof.ts";
import { textDigest } from "#automation/plex-exclusion/evidence.ts";

export const CrashFixtureRootSchema = z.strictObject({
  library: z.string(),
  control: z.string(),
  downloads: z.string(),
  controlPolicy: z.literal("plex-excluded"),
});

export type CrashFixtureRoot = z.infer<typeof CrashFixtureRootSchema>;

export const CrashFixtureBaseShape = {
  databaseUrl: z
    .url()
    .refine((value) => new URL(value).hostname === "127.0.0.1"),
  roots: z.strictObject({
    movies: CrashFixtureRootSchema,
    tv: CrashFixtureRootSchema,
  }),
  workerPodUid: z.string(),
  phase: z.string(),
};

export async function readCrashFixtureConfig<T extends z.ZodType>(
  schema: T,
): Promise<z.output<T>> {
  return schema.parse(
    JSON.parse(await readFile(z.string().parse(process.argv[2]), "utf8")),
  );
}

export async function verifyCrashFixtureExclusion(
  db: Database,
  root: Pick<CrashFixtureRoot, "library" | "control">,
  canonical: { library: string; control: string },
  errorMessage: string,
) {
  const proof = await requirePlexExclusionDatabaseProof(db, canonical);
  if (
    textDigest(
      await readFile(path.join(root.library, ".plexignore"), "utf8"),
    ) !== proof.rootMarkerSha256 ||
    textDigest(
      await readFile(path.join(root.control, ".plexignore"), "utf8"),
    ) !== proof.controlMarkerSha256
  )
    throw new Error(errorMessage);
}
