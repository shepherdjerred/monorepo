#!/usr/bin/env bun
// Atomically registers trusted monorepo checkouts and Herdr/Claude worktrees in
// ~/.gemini/antigravity-cli/settings.json so `agy` does not stall on the
// workspace trust prompt inside Jerred's own monorepo.
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

function normalize(dir: string): string {
  const resolved = path.resolve(dir).replaceAll("\\", "/").replace(/\/+$/u, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isTrustedRepoWorkspace(
  dir: string,
  homeDir = homedir(),
): boolean {
  const target = normalize(dir);
  const home = normalize(homeDir);
  const allowedRoots = [
    `${home}/git/monorepo`,
    `${home}/.herdr/worktrees/monorepo`,
  ];
  return allowedRoots.some(
    (root) => target === root || target.startsWith(`${root}/`),
  );
}

export async function ensureTrustedWorkspace(
  settingsPath: string,
  dir: string,
): Promise<boolean> {
  const target = path.resolve(dir);
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await readFile(settingsPath, "utf8"));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      raw = { ...parsed };
    }
  } catch {
    // File missing or unreadable; create with trustedWorkspaces.
  }
  const rawList: unknown[] = Array.isArray(raw["trustedWorkspaces"])
    ? raw["trustedWorkspaces"]
    : [];
  const existing: string[] = [];
  for (const v of rawList) {
    if (typeof v === "string") existing.push(v);
  }
  if (existing.includes(target)) return false;

  const updated = {
    ...raw,
    trustedWorkspaces: [...existing, target],
  };
  await mkdir(path.dirname(settingsPath), { recursive: true, mode: 0o700 });
  const tmp = `${settingsPath}.${randomUUID()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(updated, null, 2)}\n`, {
    mode: 0o600,
  });
  if (process.platform !== "win32") await chmod(tmp, 0o600);
  await rename(tmp, settingsPath);
  return true;
}

if (import.meta.main) {
  const dir = process.argv[2] ?? process.cwd();
  const home = homedir();
  if (isTrustedRepoWorkspace(dir, home)) {
    const settingsPath = path.join(
      home,
      ".gemini/antigravity-cli/settings.json",
    );
    await ensureTrustedWorkspace(settingsPath, dir);
  }
}
