import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { homedir, hostname as osHostname } from "node:os";
import path from "node:path";

/** State file written under ~/.local/state/agent-reporter/worktrees/<hash>.json. */
export type AgentWorktreeRecord = {
  readonly hostname: string;
  readonly path: string;
  readonly repo: string;
  readonly branch: string;
  readonly createdByAgent: true;
  readonly createdAt: string;
  readonly herdrSpace: string | null;
};

export type PersistWorktreeOptions = {
  readonly recordWorktree?:
    | ((record: AgentWorktreeRecord) => Promise<void>)
    | undefined;
  readonly hostname?: (() => string) | undefined;
  readonly now?: (() => string) | undefined;
  readonly machine: string | null;
  readonly repo: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly herdrSpace: string | null;
};

/** Deterministic state file path for an agent-created worktree record. */
export function agentWorktreeRecordPath(
  worktreePath: string,
  stateRoot: string = path.join(
    homedir(),
    ".local/state/agent-reporter/worktrees",
  ),
): string {
  const hash = createHash("sha256")
    .update(worktreePath)
    .digest("hex")
    .slice(0, 16);
  return path.join(stateRoot, `${hash}.json`);
}

/**
 * Atomically writes an agent-created worktree record so `toolkit agent daemon`
 * can report `createdByAgent: true` worktrees to the Central Agent Registry.
 * Best-effort: never throws or blocks worktree creation.
 */
export async function writeAgentWorktreeRecord(
  record: AgentWorktreeRecord,
  options: { readonly stateRoot?: string } = {},
): Promise<string | null> {
  try {
    const dir =
      options.stateRoot ??
      path.join(homedir(), ".local/state/agent-reporter/worktrees");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    const target = agentWorktreeRecordPath(record.path, dir);
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, {
      mode: 0o600,
    });
    await chmod(temporary, 0o600);
    await rename(temporary, target);
    return target;
  } catch {
    return null;
  }
}

/** Best-effort wrapper invoked by `createWorktree` after opening a space. */
export async function persistWorktreeRecord(
  options: PersistWorktreeOptions,
): Promise<void> {
  if (options.recordWorktree === undefined) return;
  try {
    await options.recordWorktree({
      hostname: options.machine ?? (options.hostname ?? osHostname)(),
      path: options.worktreePath,
      repo: options.repo,
      branch: options.branch,
      createdByAgent: true,
      createdAt: (options.now ?? (() => new Date().toISOString()))(),
      herdrSpace: options.herdrSpace,
    });
  } catch {
    // Best-effort: never block worktree creation.
  }
}
