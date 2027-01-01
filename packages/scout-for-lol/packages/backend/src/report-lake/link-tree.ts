import { copyFile, link, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";

export async function linkTreeContents(
  sourceDirectory: string,
  destinationDirectory: string,
): Promise<void> {
  const entries = await readdir(sourceDirectory, {
    withFileTypes: true,
    recursive: true,
  });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const source = path.join(entry.parentPath, entry.name);
    const relative = source.slice(sourceDirectory.length + 1);
    const destination = path.join(destinationDirectory, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    try {
      await link(source, destination);
    } catch {
      await copyFile(source, destination);
    }
  }
}

/**
 * Starts a build from the published one. It writes its own manifest, and drops
 * `rank_changes`: releases up to January 2027 wrote it, and nothing read it.
 */
export async function carryForwardBuild(
  publishedDir: string,
  buildDir: string,
): Promise<void> {
  await linkTreeContents(publishedDir, buildDir);
  // A build without a manifest is unusual but not worth failing over.
  await rm(path.join(buildDir, "manifest.json"), { force: true });
  await rm(path.join(buildDir, "rank_changes"), {
    recursive: true,
    force: true,
  });
}
