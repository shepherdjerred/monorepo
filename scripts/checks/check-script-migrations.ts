import path from "node:path";
import { z } from "zod";

import { run } from "../lib/run.ts";

const RetainedScriptSchema = z
  .object({
    source: z.string().endsWith(".sh"),
    disposition: z.literal("retain"),
    reason: z.string().min(1),
  })
  .strict();

const ManifestSchema = z
  .object({
    $schema: z.string().optional(),
    version: z.literal(1),
    scripts: z.array(RetainedScriptSchema),
  })
  .strict();

type RetainedScript = z.infer<typeof RetainedScriptSchema>;
const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

export function validateManifestStructure(entries: RetainedScript[]): string[] {
  const errors: string[] = [];
  const seenSources = new Set<string>();
  for (const entry of entries) {
    if (seenSources.has(entry.source)) {
      errors.push(`duplicate manifest source: ${entry.source}`);
    }
    seenSources.add(entry.source);
  }
  return errors;
}

async function existingTrackedShellScripts(): Promise<string[]> {
  const result = await run(
    ["git", "ls-files", "-z", "*.sh", ":(exclude)sandbox/**"],
    { capture: true, secret: true, cwd: REPOSITORY_ROOT },
  );
  const paths = result.stdout.split("\0").filter((filePath) => filePath !== "");
  const checks = await Promise.all(
    paths.map(async (filePath) => ({
      exists: await Bun.file(path.resolve(REPOSITORY_ROOT, filePath)).exists(),
      path: filePath,
    })),
  );
  return checks
    .filter(({ exists }) => exists)
    .map(({ path: filePath }) => filePath);
}

export async function checkScriptMigrations(): Promise<void> {
  const manifest = ManifestSchema.parse(
    await Bun.file(`${import.meta.dir}/../script-migrations.json`).json(),
  );
  const errors = validateManifestStructure(manifest.scripts);
  const manifestSources = new Set(manifest.scripts.map(({ source }) => source));
  for (const source of await existingTrackedShellScripts()) {
    if (!manifestSources.has(source)) {
      errors.push(`tracked shell script is missing from manifest: ${source}`);
    }
  }

  const existenceChecks = await Promise.all(
    manifest.scripts.map(async (entry) => ({
      source: entry.source,
      exists: await Bun.file(
        path.resolve(REPOSITORY_ROOT, entry.source),
      ).exists(),
    })),
  );
  for (const { source, exists } of existenceChecks) {
    if (!exists) {
      errors.push(`retained shell script is missing: ${source}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Retained shell script allowlist check failed:\n${errors
        .map((error) => `- ${error}`)
        .join("\n")}`,
    );
  }
  console.log(
    `script migrations: ${manifest.scripts.length.toString()} retained shell scripts verified`,
  );
}

if (import.meta.main) {
  await checkScriptMigrations();
}
