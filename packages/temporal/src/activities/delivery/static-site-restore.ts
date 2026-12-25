import { mkdir, rm } from "node:fs/promises";
import {
  decompressStaticArchive,
  restoreStaticArchive,
} from "@shepherdjerred/root-scripts/lib/static-site-archive.ts";
import type { StaticSiteSelection } from "./static-site-selection.ts";

/**
 * Downloads the selected archive and restores its files into `source`,
 * whether it is stored plain or compressed. Its digest is that of the plain
 * tar, and no file is written until the tar has that digest.
 */
export async function restoreSelected(
  { archive, format }: StaticSiteSelection,
  source: string,
  download: (uri: string, file: string, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
): Promise<string[]> {
  const tar = `${source}.tar`;
  if (format === "compressed") {
    const compressed = `${tar}.zst`;
    await download(archive.uri, compressed, signal);
    await decompressStaticArchive({
      archive: compressed,
      output: tar,
      expectedDigest: archive.digest,
      signal,
    });
    await rm(compressed);
  } else await download(archive.uri, tar, signal);
  await mkdir(source);
  return await restoreStaticArchive(tar, source, archive.digest);
}
