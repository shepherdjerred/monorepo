import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import type { ActionItem } from "@shepherdjerred/iris-protocol/permissions";
import { z } from "zod";
import { VaultStoreError } from "./store.ts";

/**
 * Installs the guard, the program that holds Iris's other credentials. The
 * vault runs as root, so a release goes in only after a passkey approved its
 * exact SHA-256.
 */

export const GUARD_UPDATE_SCOPE = "guard:update";

export const GuardReleaseInputSchema = z.object({
  chatId: z.string().min(1).max(160),
  sha256: z.string().regex(/^[\da-f]{64}$/u),
  path: z.string().startsWith("/"),
});

const RELEASE_NAME = /^[\da-f]{64}$/u;

/** Says what it really is, whatever the daemon called it. */
export function describeGuardUpdate(item: ActionItem): ActionItem {
  return {
    type: "action",
    kind: "guard_update",
    scopeKey: GUARD_UPDATE_SCOPE,
    scopeLabel: "Iris guard updates",
    label: "Install a new version of the Iris guard",
    reason:
      "It holds the Minecraft, Discord, forum and Home Assistant credentials. Approve only after a deploy you know about.",
    fingerprint: item.fingerprint,
    onceOnly: true,
    details: { Version: item.fingerprint.slice(0, 12), risk: "high" },
  };
}

export type GuardInstaller = {
  /** The installed release's SHA-256, or null before the first install. */
  readonly current: () => Promise<string | null>;
  readonly install: (sourcePath: string, sha256: string) => Promise<void>;
};

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of Bun.file(file).stream()) hash.update(chunk);
  return hash.digest("hex");
}

async function runOrThrow(argv: readonly string[]): Promise<void> {
  const child = Bun.spawn([...argv], {
    stdout: "ignore",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stderr, exitCode] = await Promise.all([
    child.stderr.text(),
    child.exited,
  ]);
  if (exitCode !== 0) {
    throw new VaultStoreError(400, `${argv[0] ?? ""} failed: ${stderr}`);
  }
}

export function createGuardInstaller(
  root = "/usr/local/libexec/iris-guard",
  restart: () => Promise<void> = () =>
    runOrThrow([
      "/bin/launchctl",
      "kickstart",
      "-k",
      "system/com.jerred.iris-guard",
    ]),
): GuardInstaller {
  const releases = path.join(root, "releases");
  const link = path.join(root, "current");

  async function current(): Promise<string | null> {
    if (!(await Bun.file(path.join(link, "iris-guard")).exists())) return null;
    return path.basename(await readlink(link));
  }

  return {
    current,
    install: async (sourcePath, sha256) => {
      const previous = await current();
      if (previous === null) {
        throw new VaultStoreError(409, "The guard isn't installed on this Mac");
      }
      // Hash the copy only root can change, not the file it came from.
      const archive = path.join(releases, `${sha256}.tar`);
      const release = path.join(releases, sha256);
      await copyFile(sourcePath, archive);
      try {
        if ((await hashFile(archive)) !== sha256) {
          throw new VaultStoreError(409, "That isn't the version you approved");
        }
        await rm(release, { recursive: true, force: true });
        await mkdir(release);
        await chmod(release, 0o755);
        // The guard's own user has to read it, and the vault's umask is 077.
        await runOrThrow([
          "/bin/sh",
          "-c",
          'umask 022; exec /usr/bin/tar --no-same-owner --no-same-permissions -xf "$1" -C "$2"',
          "sh",
          archive,
          release,
        ]);
      } finally {
        await rm(archive, { force: true });
      }
      const next = `${link}.new`;
      await rm(next, { force: true });
      await symlink(path.join("releases", sha256), next);
      await rename(next, link);
      await restart();
      for (const name of await readdir(releases)) {
        if (name !== sha256 && name !== previous && RELEASE_NAME.test(name)) {
          await rm(path.join(releases, name), { recursive: true, force: true });
        }
      }
    },
  };
}
