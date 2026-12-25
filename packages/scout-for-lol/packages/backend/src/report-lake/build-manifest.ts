import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("report-lake-build-manifest");

/**
 * A published build's `manifest.json`, read back by the compactor.
 *
 * Only the fields a later run actually consults are declared; the manifest also
 * carries row counts and `builtAt` for operators, which nothing reads back.
 */
const BuildManifestSchema = z.looseObject({
  schemaFingerprint: z.string().min(1).optional(),
  buildId: z.string().min(1).optional(),
});

/**
 * Whether this build was finished: its own manifest is written last.
 *
 * A manifest naming another build does not count. Folds and catch-up passes
 * first link the whole previous build, manifest included, so one killed at that
 * point leaves a partial build holding the previous build's manifest. Neither
 * does one that does not parse, since writing it is not atomic. Any other read
 * failure throws.
 */
export async function isFinishedBuild(buildDir: string): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(path.join(buildDir, "manifest.json"), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return false;
  }
  const parsed = BuildManifestSchema.safeParse(raw);
  return parsed.success && parsed.data.buildId === path.basename(buildDir);
}

/**
 * The lake column fingerprint a published build was written at, or undefined
 * when that cannot be established.
 *
 * Undefined is a real answer rather than an error being swallowed. Builds
 * published before the fingerprint existed carry no such field, and `Bun.write`
 * is not atomic, so a crash mid-write can leave a truncated file. Both mean the
 * same thing — we cannot prove the published parquet's physical layout. During
 * the schema bridge, callers must refuse to fold or rebuild an existing unknown
 * layout rather than bypassing the default-off upgrade gate. Reporting a
 * fingerprint we did not actually read would be the dangerous failure.
 */
export async function readBuildFingerprint(
  buildDir: string,
): Promise<string | undefined> {
  const file = Bun.file(path.join(buildDir, "manifest.json"));
  if (!(await file.exists())) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = await file.json();
  } catch (error) {
    logger.warn(
      `Published build manifest at ${buildDir} could not be parsed; treating its lake schema as unknown`,
      error,
    );
    return undefined;
  }
  const parsed = BuildManifestSchema.safeParse(raw);
  return parsed.success ? parsed.data.schemaFingerprint : undefined;
}
