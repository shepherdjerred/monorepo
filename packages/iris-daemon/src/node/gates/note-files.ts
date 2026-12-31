import { copyFile, mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/** Keeps what a note said before Iris changes it. */
export async function keepNoteCopy(
  notePath: string,
  copyPath: string,
): Promise<void> {
  await mkdir(path.dirname(copyPath), { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-");
  await copyFile(notePath, `${copyPath}.${stamp}`);
}

/** Writes beside the note and moves it into place, so it's never half written. */
export async function writeNote(
  notePath: string,
  content: string,
): Promise<void> {
  const tmpPath = path.join(
    path.dirname(notePath),
    `.iris-write-${crypto.randomUUID().slice(0, 8)}.tmp`,
  );
  await writeFile(tmpPath, content, "utf8");
  await rename(tmpPath, notePath);
}
