import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { createZstdCompress } from "node:zlib";
import { Encrypter } from "age-encryption";
import {
  selectBackupFiles,
  stageBackupFiles,
} from "#src/backup/backup-files.ts";

export type IrisBackup = {
  /** The encrypted archive. Call `dispose` once it has been sent. */
  readonly filePath: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly fileCount: number;
  readonly skippedScratchCount: number;
  readonly dispose: () => Promise<void>;
};

function copyDatabase(source: string, target: string): void {
  const db = new Database(source, { readonly: true });
  try {
    db.query("VACUUM INTO ?").run(target);
  } finally {
    db.close();
  }
}

async function writeEncrypted(
  plain: ReadableStream<Uint8Array>,
  recipient: string,
  target: string,
): Promise<{ readonly bytes: number; readonly sha256: string }> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  const compressed = Readable.fromWeb(plain).compose(createZstdCompress());
  const encrypted = await encrypter.encrypt(Readable.toWeb(compressed));
  const hash = createHash("sha256");
  const writer = Bun.file(target).writer();
  let bytes = 0;
  for await (const chunk of encrypted) {
    hash.update(chunk);
    bytes += chunk.byteLength;
    await writer.write(chunk);
    await writer.flush();
  }
  await writer.end();
  return { bytes, sha256: hash.digest("hex") };
}

/**
 * Archive the Iris home, compressed and encrypted to an age public key. This
 * host cannot read the result back, and neither can whoever stores it.
 */
export async function createIrisBackup(options: {
  readonly irisHome: string;
  readonly recipient: string;
  readonly now?: Date;
}): Promise<IrisBackup> {
  const { irisHome, recipient, now = new Date() } = options;
  const cacheDir = path.join(irisHome, "cache");
  await mkdir(cacheDir, { recursive: true });
  const workDir = await mkdtemp(path.join(cacheDir, "backup-"));
  const dispose = () => rm(workDir, { recursive: true, force: true });
  try {
    const selected = await selectBackupFiles(irisHome);
    const { skippedScratch } = selected;
    const staged = path.join(workDir, "staged");
    await mkdir(staged);
    // Iris keeps writing during a backup, so archive a copy that cannot change.
    const files = await stageBackupFiles(irisHome, staged, selected.files);
    copyDatabase(
      path.join(irisHome, "index.sqlite"),
      path.join(staged, "index.sqlite"),
    );
    await Bun.write(
      path.join(staged, "backup-manifest.json"),
      JSON.stringify(
        { version: 1, createdAt: now.toISOString(), files, skippedScratch },
        null,
        2,
      ),
    );

    const tar = Bun.spawn(["/usr/bin/tar", "-cf", "-", "-C", staged, "."], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      env: { COPYFILE_DISABLE: "1" },
    });
    const filePath = path.join(workDir, "iris.tar.zst.age");
    const [written, exitCode, stderr] = await Promise.all([
      writeEncrypted(tar.stdout, recipient, filePath),
      tar.exited,
      new Response(tar.stderr).text(),
    ]);
    if (exitCode !== 0) {
      throw new Error(`Backup archive failed: ${stderr.trim().slice(0, 500)}`);
    }
    return {
      filePath,
      ...written,
      fileCount: files.length,
      skippedScratchCount: skippedScratch.length,
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
