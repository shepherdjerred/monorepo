import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { createZstdDecompress } from "node:zlib";
import { Decrypter } from "age-encryption";
import { z } from "zod";

const ManifestSchema = z.object({
  createdAt: z.string(),
  files: z.array(z.object({ path: z.string(), bytes: z.number() })),
  skippedScratch: z.array(z.object({ path: z.string(), bytes: z.number() })),
});

/** Decrypt a backup into an empty folder and check it against its manifest. */
export async function restoreBackup(options: {
  readonly archive: string;
  readonly identity: string;
  readonly target: string;
}): Promise<{ readonly files: number; readonly createdAt: string }> {
  const { archive, identity, target } = options;
  await mkdir(target, { recursive: true });
  const existing = await readdir(target);
  if (existing.length > 0)
    throw new Error(`Restore target is not empty: ${target}`);

  const decrypter = new Decrypter();
  decrypter.addIdentity(identity.trim());
  const compressed = await decrypter.decrypt(Bun.file(archive).stream());
  const plain = Readable.fromWeb(compressed).compose(createZstdDecompress());
  const tar = Bun.spawn(["/usr/bin/tar", "-xf", "-", "-C", target], {
    stdin: new Response(Readable.toWeb(plain)),
    stderr: "pipe",
    windowsHide: true,
  });
  const [exitCode, stderr] = await Promise.all([
    tar.exited,
    new Response(tar.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`Restore failed: ${stderr.trim()}`);

  const manifest = ManifestSchema.parse(
    await Bun.file(path.join(target, "backup-manifest.json")).json(),
  );
  for (const file of manifest.files) {
    const { size } = Bun.file(path.join(target, file.path));
    if (size !== file.bytes)
      throw new Error(`Restored file is missing or incomplete: ${file.path}`);
  }
  return { files: manifest.files.length, createdAt: manifest.createdAt };
}

if (import.meta.main) {
  const [archive, identityFile, target] = Bun.argv.slice(2);
  if (
    archive === undefined ||
    identityFile === undefined ||
    target === undefined
  )
    throw new Error(
      "Usage: bun run backup:restore <archive.age> <identity-file> <empty-folder>",
    );
  const identity = await Bun.file(identityFile).text();
  const result = await restoreBackup({ archive, identity, target });
  process.stdout.write(
    `Restored ${String(result.files)} files from ${result.createdAt}\n`,
  );
}
