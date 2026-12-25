import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { inspectPath } from "./temporary-profiles.ts";

/** What Chrome leaves in a profile it did not close: links naming host and pid. */
const CHROME_LOCKS = ["SingletonLock", "SingletonSocket", "SingletonCookie"];

/**
 * Removes the locks of a service that was killed. Chrome refuses a profile
 * whose lock names another host, and every pod has a new host name. Only for
 * an owner that starts before any browser and shares the profiles with nobody.
 */
export async function clearProfileLocks(
  profilesDir: string,
): Promise<string[]> {
  if ((await inspectPath(profilesDir)) !== "directory") return [];
  const cleared: string[] = [];
  for (const entry of await readdir(profilesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const profileDir = path.join(profilesDir, entry.name);
    const held = await inspectPath(path.join(profileDir, "SingletonLock"));
    for (const name of CHROME_LOCKS) {
      // Removes the link itself, never what it points to.
      await rm(path.join(profileDir, name), { force: true });
    }
    if (held !== "missing") cleared.push(entry.name);
  }
  return cleared;
}
