import { chmod, chown, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import nodePath from "node:path";
import {
  discardFormattingOnlyChanges,
  generatedTextPaths,
} from "#activities/scout/scout-generated-preflight.ts";
import {
  runCommand as defaultRunCommand,
  type GitCommandRunner,
} from "#activities/scout/scout-season-refresh-git.ts";
import { parsePorcelainPaths } from "#shared/porcelain.ts";

const ALLOWED_REMEDIATION_RUNTIME_ENV_KEYS = new Set([
  "BUN_INSTALL",
  "CARGO_HOME",
  "GOMODCACHE",
  "GOPATH",
  "HOME",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "MISE_CONFIG_DIR",
  "MISE_DATA_DIR",
  "NODE_EXTRA_CA_CERTS",
  "NO_PROXY",
  "PATH",
  "RUSTUP_HOME",
  "SHELL",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "TZ",
  "USER",
  "UV_CACHE_DIR",
  "XDG_CACHE_HOME",
]);

/** What Git and the GitHub CLI need to reach the remote and name the author. */
const GIT_ENV_KEYS = new Set([
  "GIT_AUTHOR_EMAIL",
  "GIT_AUTHOR_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_COMMITTER_NAME",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "NO_PROXY",
  "PATH",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "TMPDIR",
]);

export function remediationAgentEnv(
  sourceEnv: Readonly<Record<string, string | undefined>> = Bun.env,
): Record<string, string> {
  const allowlisted: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (
      typeof value === "string" &&
      ALLOWED_REMEDIATION_RUNTIME_ENV_KEYS.has(key)
    ) {
      allowlisted[key] = value;
    }
  }
  return allowlisted;
}

export function remediationDenyReadPaths(
  workerPid: number = process.pid,
): string[] {
  return [
    ...new Set([
      // Other runs keep their checkouts in the scratch space.
      "/tmp",
      tmpdir(),
      // Codex keeps its own state here. Commands do not need it.
      nodePath.join(homedir(), ".codex"),
      "/run/secrets",
      "/var/run/secrets",
      "/var/lib/git-backups",
      "/etc/talos",
      "/etc/kubernetes",
      "/proc/1",
      `/proc/${String(workerPid)}`,
    ]),
  ];
}

/** Every inherited variable that is not in `allowed` is removed explicitly. */
function isolatedEnv(
  allowed: ReadonlySet<string>,
  overrides: Readonly<Record<string, string | undefined>>,
  sourceEnv: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const isolated: Record<string, string | undefined> = {};
  for (const key of new Set([
    ...Object.keys(Bun.env),
    ...Object.keys(sourceEnv),
  ])) {
    const value = key in sourceEnv ? sourceEnv[key] : Bun.env[key];
    isolated[key] =
      typeof value === "string" && allowed.has(key) ? value : undefined;
  }
  return { ...isolated, ...overrides };
}

export function isolatedRemediationCommandEnv(
  overrides: Readonly<Record<string, string | undefined>> = {},
  sourceEnv: Readonly<Record<string, string | undefined>> = Bun.env,
): Record<string, string | undefined> {
  return isolatedEnv(
    ALLOWED_REMEDIATION_RUNTIME_ENV_KEYS,
    overrides,
    sourceEnv,
  );
}

/**
 * Environment for Git and the GitHub CLI. The home directory belongs to the
 * run, and Git reads no user or system configuration.
 */
export function remediationGitEnv(
  home: string,
  overrides: Readonly<Record<string, string | undefined>> = {},
  sourceEnv: Readonly<Record<string, string | undefined>> = Bun.env,
): Record<string, string | undefined> {
  return isolatedEnv(
    GIT_ENV_KEYS,
    {
      HOME: home,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      ...overrides,
    },
    sourceEnv,
  );
}

export function isSafeRelativeRepoPath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\0")) {
    return false;
  }
  const segments = new Set(path.split("/"));
  return !segments.has("..") && !segments.has(".git");
}

export async function createScratchWorkspace(
  slug: string,
  providerGid?: number,
): Promise<{
  tempDir: string;
  repoDir: string;
  cleanup: () => Promise<void>;
}> {
  const tempDir = await mkdtemp(
    nodePath.join(tmpdir(), `temporal-remediation-${slug}-`),
  );
  try {
    if (providerGid !== undefined) await chown(tempDir, -1, providerGid);
    await chmod(tempDir, providerGid === undefined ? 0o711 : 0o750);
  } catch (error: unknown) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
  return {
    tempDir,
    repoDir: `${tempDir}/monorepo`,
    cleanup: () => rm(tempDir, { recursive: true, force: true }),
  };
}

export async function listDirtyRepoPaths(
  repoDir: string,
  commandRunner: GitCommandRunner = defaultRunCommand,
): Promise<string[]> {
  const status = await commandRunner(
    ["git", "status", "--porcelain", "-uall"],
    {
      cwd: repoDir,
      trimStdout: false,
    },
  );
  return [...new Set(parsePorcelainPaths(status))].sort((left, right) =>
    left.localeCompare(right),
  );
}

export async function revertSingleRepoPath(
  repoDir: string,
  path: string,
  commandRunner: GitCommandRunner = defaultRunCommand,
): Promise<void> {
  if (!isSafeRelativeRepoPath(path)) {
    return;
  }
  const tracked = await commandRunner(["git", "ls-files", "--", path], {
    cwd: repoDir,
  });
  if (tracked.length > 0) {
    await commandRunner(["git", "checkout", "--", path], { cwd: repoDir });
    return;
  }
  await rm(nodePath.join(repoDir, path), { recursive: true, force: true });
}

/**
 * Format the changed files with the formatter of a checkout that was installed
 * before those files were written to it.
 */
export async function formatRemediationFiles(input: {
  repoDir: string;
  changedFiles: readonly string[];
  commandRunner: GitCommandRunner;
}): Promise<void> {
  const run = (
    command: string[],
    options: {
      cwd: string;
      env?: Record<string, string | undefined>;
      trimStdout?: boolean;
    },
  ): Promise<string> =>
    input.commandRunner(command, {
      cwd: options.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.trimStdout === undefined
        ? {}
        : { trimStdout: options.trimStdout }),
    });
  const existingTextPaths: string[] = [];
  for (const path of generatedTextPaths(input.changedFiles)) {
    if (await Bun.file(`${input.repoDir}/${path}`).exists()) {
      existingTextPaths.push(path);
    }
  }
  if (existingTextPaths.length === 0) return;
  await run(
    [
      "bunx",
      "--no-install",
      "oxfmt",
      "--write",
      "--no-error-on-unmatched-pattern",
      "--",
      ...existingTextPaths,
    ],
    { cwd: input.repoDir },
  );
  await discardFormattingOnlyChanges({
    repoDir: input.repoDir,
    changedFiles: existingTextPaths,
    component: "codex-pr-remediation",
    runCommand: run,
  });
}

export function remediationBranchName(
  slug: string,
  unifiedDiff: string,
): string {
  const digest = new Bun.CryptoHasher("sha256")
    .update(unifiedDiff)
    .digest("hex");
  return `chore/${slug}-${digest.slice(0, 8)}`;
}

export async function unifiedDiffForFiles(
  repoDir: string,
  files: readonly string[],
  commandRunner: GitCommandRunner = defaultRunCommand,
): Promise<string> {
  for (const file of files) {
    const tracked = await commandRunner(
      ["git", "--literal-pathspecs", "ls-files", "--", file],
      { cwd: repoDir },
    );
    if (tracked.length === 0) {
      await commandRunner(
        ["git", "--literal-pathspecs", "add", "-N", "--", file],
        { cwd: repoDir },
      );
    }
  }
  return commandRunner(
    [
      "git",
      "--literal-pathspecs",
      "-c",
      "core.pager=cat",
      "diff",
      "--no-color",
      "--",
      ...files,
    ],
    { cwd: repoDir },
  );
}

export function buildRemediationPrBody(input: {
  why: string;
  what: string;
  changedFiles: readonly string[];
  resolvedCount: number;
  unresolvedCount: number;
  verificationSummary: string;
  demo: string;
  autoMerge: boolean;
}): string {
  return [
    "## Why",
    "",
    input.why,
    "",
    "## What",
    "",
    input.what,
    "",
    `- Resolved items: ${String(input.resolvedCount)}`,
    `- Unresolved items: ${String(input.unresolvedCount)}`,
    `- Changed files (${String(input.changedFiles.length)}): ${input.changedFiles.map((file) => `\`${file}\``).join(", ")}`,
    "",
    "## Verification",
    "",
    input.verificationSummary,
    "",
    input.autoMerge
      ? "Auto-merge requested after Woodpecker CI and automated review pass. Live post-merge runtime acceptance has not run."
      : "Auto-merge is disabled; human review and merge required. Live post-merge runtime acceptance has not run.",
    "",
    "## Demo",
    "",
    input.demo,
  ].join("\n");
}
