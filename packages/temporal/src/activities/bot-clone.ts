import { mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { runCommand } from "./data-dragon/data-dragon-shell.ts";

export type BotCloneCommandRunner = typeof runCommand;

export const DEFAULT_MONOREPO_URL =
  "https://github.com/shepherdjerred/monorepo.git";
export const DEFAULT_MONOREPO_BRANCH = "main";
export const MONOREPO_SPARSE_CHECKOUT_PATTERNS = ["/*", "!/sandbox/"] as const;

export const BOT_CLONE_TEMP_DIR_PREFIXES = [
  "dpp-data-refresh-",
  "renovate-ranking-",
  "scout-queue-windows-",
  "scout-showcase-refresh-",
  "scout-data-dragon-",
  "scout-lane-priors-",
  "scout-champion-meta-",
  "scout-tip-refresh-",
  "scout-season-refresh-",
  "llm-catalog-refresh-",
  "crd-imports-refresh-",
  "schedule-rehearsal-",
  "glitter-context-audit-",
  "glitter-context-refresh-",
  "git-backup-bundle-",
] as const;

// Mirrors scripts/lib/transient.ts's TRANSIENT_ERROR_PATTERN, kept in sync by
// hand: that package (@shepherdjerred/root-scripts) has no `exports` map and
// isn't set up as a cross-package library (its own doc comment scopes it to
// CI-script exit-code semantics), so this duplicates the minimal classifier
// rather than reshaping that package's boundary. A `registry.npmjs.org`
// tarball-extraction blip during
// rootInstallWithoutHooks forced Temporal's full 5-minute-backoff activity
// retry, redoing the whole clone+build+asset-download pipeline for one
// flaky install.
const TRANSIENT_INSTALL_ERROR_PATTERN =
  /\bHTTP(?:\/\d(?:\.\d)?)?\s+5\d\d\b|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|connection reset|connection refused|temporary failure in name resolution|Fail extracting tarball|failed to download/i;

export function isTransientInstallError(error: unknown): boolean {
  const text =
    error instanceof Error
      ? `${error.message}\n${error.stack ?? ""}`
      : String(error);
  return TRANSIENT_INSTALL_ERROR_PATTERN.test(text);
}

/**
 * Retries `attempt` a few times on a transient-looking failure with a short
 * fixed delay, so a registry blip costs seconds instead of falling through to
 * Temporal's much coarser 5-minute activity-level retry (which redoes the
 * entire clone + build + asset-download pipeline). Non-transient errors
 * (a genuinely broken lockfile, a real config error) still fail immediately.
 * Exported so tests can override `delaySeconds` to 0 and avoid real sleeps.
 */
export async function withInstallRetry(
  attempt: () => Promise<void>,
  maxAttempts = 3,
  delaySeconds = 5,
): Promise<void> {
  for (let i = 1; i <= maxAttempts; i += 1) {
    try {
      await attempt();
      return;
    } catch (error) {
      if (i === maxAttempts || !isTransientInstallError(error)) {
        throw error;
      }
      console.warn(
        `bun install attempt ${String(i)} failed transiently, retrying in ${String(delaySeconds)}s: ${error instanceof Error ? error.message : String(error)}`,
      );
      await Bun.sleep(delaySeconds * 1000);
    }
  }
}

// Environment preparation for the ephemeral bot clones the deterministic
// PR-creating activities (data-dragon, scout-season-refresh, llm-catalog-refresh)
// make under /tmp. Every activity that clones the monorepo MUST prepare the
// clone through these helpers — the weekly `schedule-rehearsal-weekly`
// schedule drives these exact functions against current main, so environment
// logic added here is what gets validated before the weekend jobs run.
// Hand-rolling install steps in an activity puts them outside that safety net,
// which previously let weekly refreshes remain broken for a month.

/**
 * Per-run Bun install cache directory for a bot clone, sibling to the git
 * checkout inside the same unique `/tmp/<activity>-<uuid>` tempDir. The
 * worker image bakes a single `BUN_INSTALL_CACHE_DIR=/tmp/bun-install-cache`
 * into the container env (by the since-removed CI image build), which sits on an
 * `emptyDir` scoped to the pod's lifetime — every activity invocation on
 * the single long-lived worker pod shares that one cache directory for as
 * long as the pod stays up between deploys. Overriding it per-call to a
 * fresh path under this run's own tempDir means no run ever reads or writes
 * cache state left behind by another run, past or concurrent (the cause of
 * a `Cannot find module '@shepherdjerred/llm-models'` recurrence in
 * `scout-data-dragon-weekly-refresh` even after the producer build was fixed.
 */
export function botCloneCacheDir(repoDir: string): string {
  return `${repoDir}/../bun-install-cache`;
}

/**
 * Root `bun install` for an ephemeral bot clone, with lifecycle scripts
 * suppressed. Bot clones are not dev checkouts: the root `prepare` script
 * runs `lefthook install`, which would arm the full dev pre-commit suite for
 * the bot's later `git commit` — inside the worker pod, where the hook
 * environment (gitleaks binary, per-package toolchains) doesn't exist.
 * Woodpecker CI on the PR the bot opens is the real quality gate. Root
 * devDependencies (prettier, prettier-plugin-astro, lefthook, knip,
 * markdownlint) have no lifecycle scripts of their own, so `--ignore-scripts`
 * loses nothing else.
 */
export async function rootInstallWithoutHooks(
  repoDir: string,
  commandRunner: BotCloneCommandRunner = runCommand,
): Promise<void> {
  await withInstallRetry(async () => {
    await commandRunner(
      ["bun", "install", "--frozen-lockfile", "--ignore-scripts"],
      {
        cwd: repoDir,
        env: { BUN_INSTALL_CACHE_DIR: botCloneCacheDir(repoDir) },
      },
    );
  });
}

/**
 * Build the `@shepherdjerred/llm-models` workspace producer inside an
 * already-installed bot clone. Its `dist/` entrypoint is gitignored, so a
 * fresh clone ships it unbuilt even though the root install links it.
 */
export async function buildLlmModels(
  repoDir: string,
  commandRunner: BotCloneCommandRunner = runCommand,
): Promise<void> {
  const pkgDir = `${repoDir}/packages/llm-models`;
  const cacheDir = botCloneCacheDir(repoDir);
  await commandRunner(["bun", "run", "build"], {
    cwd: pkgDir,
    env: { BUN_INSTALL_CACHE_DIR: cacheDir },
  });
}

/**
 * Build the browser/node-safe Glitter context workspace inside an
 * already-installed clone. Its exports point at gitignored dist files, so its
 * consumers must never run before this producer has been generated and
 * built. No Scout workspace consumes it, so `installScoutWorkspace` does not
 * build it.
 */
export async function buildGlitterContext(
  repoDir: string,
  commandRunner: BotCloneCommandRunner = runCommand,
): Promise<void> {
  const pkgDir = `${repoDir}/packages/glitter-context`;
  const cacheDir = botCloneCacheDir(repoDir);
  await commandRunner(["bun", "run", "build"], {
    cwd: pkgDir,
    env: { BUN_INSTALL_CACHE_DIR: cacheDir },
  });
}

/**
 * Generate Scout's Prisma client and branded types inside an already-installed
 * bot clone. The hook-free root install intentionally skips lifecycle scripts,
 * so generated backend imports must be prepared explicitly before snapshot
 * refresh tests run.
 */
export async function generateScoutBackend(
  repoDir: string,
  commandRunner: BotCloneCommandRunner = runCommand,
): Promise<void> {
  const pkgDir = `${repoDir}/packages/scout-for-lol/packages/backend`;
  const cacheDir = botCloneCacheDir(repoDir);
  await commandRunner(["bun", "run", "db:generate"], {
    cwd: pkgDir,
    env: { BUN_INSTALL_CACHE_DIR: cacheDir },
  });
}

/**
 * Install the one root workspace in a bot clone, generate Scout's backend, then
 * build the generated shared-package producer Scout imports
 * (`@shepherdjerred/llm-models`, used by the backend). Package-local
 * installs are invalid in this monorepo: every workspace dependency is
 * resolved by the root package.json and root bun.lock.
 */
export async function installScoutWorkspace(
  repoDir: string,
  commandRunner: BotCloneCommandRunner = runCommand,
): Promise<void> {
  await rootInstallWithoutHooks(repoDir, commandRunner);
  await generateScoutBackend(repoDir, commandRunner);
  await buildLlmModels(repoDir, commandRunner);
}

/**
 * Forcibly disarm any git hooks armed in this ephemeral clone, regardless of
 * how they got armed. `rootInstallWithoutHooks`'s `--ignore-scripts` only
 * prevents ITS OWN call from arming hooks — it can't un-arm hooks a prior,
 * uncontrolled agent session already installed (e.g. a Claude/Codex SDK run
 * with shell access running a plain `bun install` on its
 * own initiative before this point, which is what broke
 * `scout-season-refresh-weekly` on 2026-07-12: Claude has Bash access and
 * `packages/scout-for-lol/CLAUDE.md` documents "run `bun install` to re-copy
 * stale deps" — correct advice for a human dev checkout, but it arms lefthook
 * when followed inside a bot clone). Call this immediately before any
 * bot-style `git commit` in a bot clone, as a mechanism-agnostic safety net —
 * it doesn't matter what armed the hooks, only that they're gone before the
 * commit that must not trigger them.
 *
 * Deleting files under `.git/hooks` only helps if hooks actually live there.
 * `lefthook install` points `core.hooksPath` at `.git/hooks` in this repo
 * today, but that's a lefthook default, not a guarantee — a global
 * `~/.gitconfig` or a differently configured lefthook could point
 * `core.hooksPath` at an arbitrary directory outside `.git/hooks`, in which
 * case the delete above silently misses every hook file and this "disarm"
 * would do nothing.
 *
 * `git config --get core.hooksPath` reads the *effective* value (local, then
 * global, then system), but a plain `git config --unset-all core.hooksPath`
 * writes to the *local* file only. That mismatch makes an unset-based
 * approach unsafe two ways, confirmed empirically against a repo with a
 * global `core.hooksPath`: (1) if the value is inherited from global/system
 * with no local override, there is nothing local to unset and `--unset-all`
 * exits non-zero, which trips `runCommand`'s fail-fast throw and aborts the
 * bot commit entirely; (2) if a local override coexists with a global value,
 * unsetting the local override doesn't touch the global one, so Git falls
 * back to the still-configured global hooks path and the disarm is a no-op.
 *
 * Instead, force the *local* `core.hooksPath` to point at `.git/hooks` (now
 * emptied by the delete above). Git config precedence is local > global >
 * system, so this local value always wins over any inherited hooksPath —
 * there is nothing to detect or unset, and the destination directory is
 * guaranteed empty.
 */
export async function disarmGitHooks(repoDir: string): Promise<void> {
  await runCommand(
    ["find", ".git/hooks", "-type", "f", "!", "-name", "*.sample", "-delete"],
    { cwd: repoDir },
  );
  await runCommand(
    ["git", "config", "--local", "core.hooksPath", ".git/hooks"],
    { cwd: repoDir },
  );
}

/** Best-effort cleanup of an ephemeral bot-clone temp directory under /tmp. */
export async function cleanupBotCloneTempDir(
  tempDir: string,
  commandRunner: BotCloneCommandRunner = runCommand,
): Promise<void> {
  try {
    await commandRunner(["rm", "-rf", tempDir], { cwd: "/tmp" });
  } catch {
    // best-effort cleanup
  }
}

export type CloneMonorepoForAutomationOptions = {
  readonly repoUrl?: string;
  readonly repoDir: string;
  readonly branch?: string;
  readonly cwd?: string;
  readonly commandRunner?: BotCloneCommandRunner;
  /**
   * Check out `sandbox/` too. Required by callers that read every tracked file,
   * because `git ls-files` still lists paths the sparse checkout leaves out.
   */
  readonly includeSandbox?: boolean;
};

/**
 * Shallow blobless sparse-clone of the monorepo excluding `sandbox/` (~249 MiB
 * of notebooks/data). A clone plus its root install still needs about 6.8 GiB,
 * so workers running these activities mount a disk-backed `/tmp`.
 */
export async function cloneMonorepoForAutomation(
  options: CloneMonorepoForAutomationOptions,
): Promise<void> {
  const repoUrl = options.repoUrl ?? DEFAULT_MONOREPO_URL;
  const branch = options.branch ?? DEFAULT_MONOREPO_BRANCH;
  const runner = options.commandRunner ?? runCommand;
  const parentDir = options.cwd ?? path.dirname(options.repoDir);

  await runner(
    [
      "git",
      "clone",
      "--depth",
      "1",
      "--filter=blob:none",
      "--single-branch",
      "--no-checkout",
      "--branch",
      branch,
      "--",
      repoUrl,
      options.repoDir,
    ],
    { cwd: parentDir },
  );
  if (options.includeSandbox !== true) {
    await runner(
      [
        "git",
        "sparse-checkout",
        "set",
        "--no-cone",
        ...MONOREPO_SPARSE_CHECKOUT_PATTERNS,
      ],
      { cwd: options.repoDir },
    );
  }
  await runner(["git", "checkout"], { cwd: options.repoDir });
}

export type TemporaryMonorepoCloneOptions = {
  readonly prefix: string;
  readonly rootDir?: string;
  readonly repoDirName?: string;
  readonly repoUrl?: string;
  readonly branch?: string;
  readonly commandRunner?: BotCloneCommandRunner;
  readonly createCommandRunner?: (tempDir: string) => BotCloneCommandRunner;
  readonly includeSandbox?: boolean;
  readonly onBeforeClone?: (context: {
    readonly tempDir: string;
    readonly repoDir: string;
  }) => void | Promise<void>;
};

export type TemporaryMonorepoCloneContext = {
  readonly tempDir: string;
  readonly repoDir: string;
  readonly commandRunner: BotCloneCommandRunner;
};

/**
 * Allocate an isolated temporary directory under `rootDir` (default `/tmp`),
 * perform a shallow blobless clone (without `sandbox/` by default), run `callback`,
 * and guarantee recursive removal of `tempDir` in `finally`.
 */
export async function withTemporaryMonorepoClone<T>(
  options: TemporaryMonorepoCloneOptions,
  callback: (context: TemporaryMonorepoCloneContext) => Promise<T>,
): Promise<T> {
  const rootDir = options.rootDir ?? "/tmp";
  const normalizedPrefix = options.prefix.endsWith("-")
    ? options.prefix
    : `${options.prefix}-`;
  const tempDir = await mkdtemp(path.join(rootDir, normalizedPrefix));
  const repoDir = path.join(tempDir, options.repoDirName ?? "monorepo");
  const commandRunner =
    options.createCommandRunner?.(tempDir) ??
    options.commandRunner ??
    runCommand;

  try {
    await options.onBeforeClone?.({ tempDir, repoDir });
    await cloneMonorepoForAutomation({
      ...(options.repoUrl === undefined ? {} : { repoUrl: options.repoUrl }),
      ...(options.branch === undefined ? {} : { branch: options.branch }),
      ...(options.includeSandbox === undefined
        ? {}
        : { includeSandbox: options.includeSandbox }),
      repoDir,
      cwd: tempDir,
      commandRunner,
    });
    return await callback({ tempDir, repoDir, commandRunner });
  } finally {
    try {
      await rm(tempDir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  }
}

/**
 * Best-effort startup sweep of orphaned bot-clone directories left behind in
 * `/tmp` when a worker container restarts inside the same pod (Kubernetes
 * `emptyDir` survives container restarts/OOMKills).
 */
export async function cleanupOrphanedBotCloneTempDirs(
  rootDir = "/tmp",
  prefixes: readonly string[] = BOT_CLONE_TEMP_DIR_PREFIXES,
): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (!prefixes.some((prefix) => entry.name.startsWith(prefix))) {
      continue;
    }
    try {
      await rm(path.join(rootDir, entry.name), {
        recursive: true,
        force: true,
      });
      removed.push(entry.name);
    } catch {
      // best-effort startup cleanup
    }
  }
  return removed;
}
