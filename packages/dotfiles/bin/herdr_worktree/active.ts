// The files the Herdr sidebar shows as rows: one for each worktree being made
// or removed, and for each failure until it is retried or dismissed.
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { errnoCode as errno, fields } from "../herdr_worker_cli.ts";

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errno(error) === "EPERM";
  }
}

/** Drop leftover temp files and runs whose worker is gone. */
export async function sweepActive(activeDir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(activeDir);
  } catch (error) {
    if (errno(error) === "ENOENT") return;
    throw error;
  }
  await Promise.all(
    names.map(async (name) => {
      const file = path.join(activeDir, name);
      if (name.endsWith(".tmp")) {
        await rm(file, { force: true });
        return;
      }
      if (!name.endsWith(".json")) return;
      try {
        const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
        const entry = fields(parsed, "active run");
        if (entry.get("status") === "failed") return;
        const pid = entry.get("pid");
        if (typeof pid === "number" && alive(pid)) return;
      } catch {
        // Malformed or unreadable.
      }
      await rm(file, { force: true });
    }),
  );
}

export async function publishActive(
  file: string,
  body: unknown,
): Promise<void> {
  const activeDir = path.dirname(file);
  await mkdir(activeDir, { recursive: true, mode: 0o700 });
  await chmod(activeDir, 0o700);
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(body)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}
