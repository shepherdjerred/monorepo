import type { ProbedWorktree } from "#lib/agent/daemon-entry.ts";
import type { HerdrTerminal } from "#lib/agent/herdr.ts";
import type { LocalWorktreeRecord } from "#lib/agent/state.ts";

export type GitWorktreeProbe = (cwd: string) => Promise<ProbedWorktree | null>;

export const defaultGitWorktreeProbe: GitWorktreeProbe = (cwd) => {
  const runGit = (args: string[]): string | undefined => {
    const res = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    return res.exitCode === 0
      ? res.stdout.toString().trim() || undefined
      : undefined;
  };
  const wtPath = runGit(["rev-parse", "--show-toplevel"]);
  if (wtPath === undefined) return Promise.resolve(null);
  const branch = runGit(["branch", "--show-current"]);
  const headSha = runGit(["rev-parse", "HEAD"]);
  const remoteUrl = runGit(["remote", "get-url", "origin"]);
  const statusOut = runGit(["status", "--porcelain"]);
  const repoMatch =
    remoteUrl === undefined
      ? null
      : /[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/u.exec(remoteUrl);
  return Promise.resolve({
    path: wtPath,
    ...(repoMatch?.[1] === undefined ? {} : { repo: repoMatch[1] }),
    ...(branch === undefined ? {} : { branch }),
    ...(headSha === undefined ? {} : { headSha }),
    dirty: statusOut !== undefined && statusOut.length > 0,
  });
};

export async function probeTerminalWorktree(
  terminal: HerdrTerminal,
  localWorktree: LocalWorktreeRecord | undefined,
  probe: GitWorktreeProbe | null,
): Promise<ProbedWorktree | null> {
  if (localWorktree !== undefined || probe === null || terminal.cwd === null) {
    return null;
  }
  try {
    return await probe(terminal.cwd);
  } catch {
    return null;
  }
}
