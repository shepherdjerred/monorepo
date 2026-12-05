/**
 * Rehearse the scheduled PR-creating workflows' environment preparation
 * against a repo checkout — "will the weekly Temporal jobs still run after
 * this change merges?"
 *
 * Driven by the `temporal-schedule-rehearsal` CI step, which runs this script
 * inside the PR's temporal-worker image against the PR's repo tree. It calls
 * the SAME `bot-clone.ts` helpers the activities call (never a transcription
 * of them), so the rehearsal cannot drift from what production executes.
 *
 * Canaries (each maps to a real weekly failure from June/July 2026):
 *  1. scout    — the root workspace installs, the llm-models producer builds
 *                and resolves from its Scout consumer (the backend), and a
 *                plain `bun run test` on the report package passes. No Scout
 *                workspace depends on @shepherdjerred/glitter-context, so
 *                this leg runs before anything builds that package.
 *  2. snapshot — `update-data-dragon.ts --snapshots-only`, the snapshot-test
 *                step that failed in scout-data-dragon-weekly-refresh even
 *                after the (1) fix. It historically also covered a second root
 *                `bun install --force` that wasn't isolated from the pod's
 *                shared Bun cache. That install has since been removed —
 *                workspace packages are
 *                symlinked, so nothing needed reinstalling, and `--force`
 *                re-resolved the registry and dirtied bun.lock. The leg now
 *                asserts the snapshot tests still pass with NO install between
 *                the asset download and the tests reading them.
 *  3. hooks    — the hook-free root install leaves no git hooks, a simulated
 *                agentic plain `bun install` arms none either (the root
 *                `prepare` script that armed lefthook in the 2026-07-12
 *                scout-season-refresh-weekly recurrence is gone; this leg
 *                catches it sneaking back in), a simulated agentic
 *                `bunx lefthook install` (what AGENTS.md tells every dev
 *                session to run) arms them, `disarmGitHooks` removes them
 *                again, prettier (with plugins) formats the season changelog
 *                byte-stably, and a bot-style `git commit` of a scout file
 *                succeeds without any pre-commit hook running
 *                (scout-season-refresh-weekly).
 *  4. preflight — generated-output formatting, diff checks, and focused Scout
 *                validation run in the same bot clone before publication.
 *  5. crd-imports — the cdk8s bin resolves from the cdk8s package's
 *                cdk8s-cli devDependency after the hook-free install, and the
 *                update-imports script exists (homelab-crd-imports-daily).
 *
 * Deliberately NOT rehearsed: asset downloads and Claude/Codex calls — those
 * never broke; the environment around them did.
 *
 * Usage: bun run scripts/rehearse-bot-clone.ts
 *   --repo=/abs/path/to/monorepo
 *   --baseline-files=/abs/path/to/git-ls-files-z-output
 * The target may be a plain directory (no .git) — a scratch repo is
 * initialized from the explicit tracked-file manifest so the commit canary
 * can run without staging local artifacts.
 */
import {
  botCloneCacheDir,
  buildGlitterContext,
  disarmGitHooks,
  installScoutWorkspace,
  rootInstallWithoutHooks,
} from "#activities/bot-clone.ts";
import { isAllowedGlitterContextRefreshPath } from "#activities/glitter/context/refresh/glitter-context-refresh-paths.ts";
import { runCommand } from "#activities/data-dragon/data-dragon-shell.ts";
import { runScoutGeneratedPreflight } from "#activities/scout/scout-generated-preflight.ts";
import { z } from "zod";
import {
  CHANGELOG_FILE,
  SEASONS_FILE,
} from "#activities/scout/scout-season-refresh.ts";

// The exact test that failed in the scout-data-dragon-weekly-refresh runs of
// 2026-06-20 → 2026-07-11 (via `update-data-dragon.ts`'s snapshot refresh).
const REPORT_PACKAGE = "packages/scout-for-lol/packages/report";
const REALDATA_TEST = "src/html/arena/realdata.integration.test.ts";
const DATA_PACKAGE = "packages/scout-for-lol/packages/data";
// The import that broke in June 2026 was a Scout workspace resolving the
// unbuilt @shepherdjerred/llm-models. Since #4089 the backend is its only
// Scout consumer, so resolve it from there.
const LLM_MODELS_CONSUMER = "packages/scout-for-lol/packages/backend";
const LANE_PRIOR_ARTIFACT =
  "packages/scout-for-lol/packages/data/src/lane-priors/lane-priors.generated.json";
const BASELINE_ADD_BATCH_SIZE = 250;

function parseArgs(argv: readonly string[]): {
  repoDir: string;
  baselineFiles: string;
} {
  let repoDir: string | undefined;
  let baselineFiles: string | undefined;
  for (const arg of argv) {
    if (arg.startsWith("--repo=")) {
      repoDir = arg.slice("--repo=".length);
    } else if (arg.startsWith("--baseline-files=")) {
      baselineFiles = arg.slice("--baseline-files=".length);
    }
  }
  if (repoDir === undefined || baselineFiles === undefined) {
    throw new Error(
      "usage: rehearse-bot-clone.ts --repo=/abs/path/to/monorepo " +
        "--baseline-files=/abs/path/to/git-ls-files-z-output",
    );
  }
  return { repoDir, baselineFiles };
}

async function readBaselinePaths(manifestPath: string): Promise<string[]> {
  const manifest = await Bun.file(manifestPath).text();
  const paths = manifest.split("\0").filter((path) => path.length > 0);
  if (paths.length === 0) {
    throw new Error("rehearsal baseline file manifest is empty");
  }
  return paths;
}

async function ensureScratchGitRepo(
  repoDir: string,
  baselinePaths: readonly string[],
): Promise<void> {
  const hasGit = await Bun.file(`${repoDir}/.git/HEAD`).exists();
  if (!hasGit) {
    // CI mounts the repo tree without .git; the commit canary needs one.
    await runCommand(["git", "init", "--initial-branch", "rehearsal"], {
      cwd: repoDir,
    });
  }
  // Repo-local identity (mirrors openSeasonRefreshPr) — never --global, so a
  // local run of this script can't touch the developer's gitconfig.
  await runCommand(["git", "config", "user.email", "ci@sjer.red"], {
    cwd: repoDir,
  });
  await runCommand(["git", "config", "user.name", "CI Bot"], {
    cwd: repoDir,
  });
  // Full monorepo trees hang under macOS git fsmonitor (daemon IPC stall) when
  // staging the entire scratch tree. Disable fsmonitor for this repo only.
  await runCommand(["git", "config", "core.fsmonitor", "false"], {
    cwd: repoDir,
  });
  await runCommand(["git", "config", "core.untrackedCache", "false"], {
    cwd: repoDir,
  });
  if (hasGit) return;
  for (
    let index = 0;
    index < baselinePaths.length;
    index += BASELINE_ADD_BATCH_SIZE
  ) {
    const batch = baselinePaths.slice(index, index + BASELINE_ADD_BATCH_SIZE);
    // Some tracked .gitkeep files live under ignored runtime-data directories.
    // Force-add only the manifest's explicit Git-tracked paths.
    await runCommand(["git", "add", "-f", "--", ...batch], { cwd: repoDir });
  }
  await runCommand(["git", "commit", "-m", "rehearsal baseline", "--quiet"], {
    cwd: repoDir,
  });
}

async function rehearseScoutWorkspace(repoDir: string): Promise<void> {
  console.error(
    "[rehearsal] scout: installScoutWorkspace (root install + llm-models producer)",
  );
  await installScoutWorkspace(repoDir);
  console.error("[rehearsal] scout: resolving @shepherdjerred/llm-models");
  await runCommand(
    ["bun", "-e", "await import('@shepherdjerred/llm-models')"],
    { cwd: `${repoDir}/${LLM_MODELS_CONSUMER}` },
  );
  console.error(`[rehearsal] scout: bun run test -- ${REALDATA_TEST}`);
  // Clear ENVIRONMENT like data-dragon.ts does: scout's env-var validation
  // rejects the worker pod's ENVIRONMENT=production.
  await runCommand(
    [
      "bun",
      "--no-install",
      "--bun",
      "vitest",
      "--config",
      "../../../../vitest.config.ts",
      "run",
      REALDATA_TEST,
    ],
    {
      cwd: `${repoDir}/${REPORT_PACKAGE}`,
      env: { ENVIRONMENT: undefined },
    },
  );
}

async function rehearseGlitterContextRefresh(repoDir: string): Promise<void> {
  console.error(
    "[rehearsal] glitter-context: deterministic generated package + path scope",
  );
  await buildGlitterContext(repoDir);
  const { GenerationStateDocumentSchema } =
    await import("@shepherdjerred/glitter-context/schema");
  const statePath = `${repoDir}/packages/glitter-context/data/generation-state.json`;
  const generatedPath = `${repoDir}/packages/glitter-context/src/generated-data.ts`;
  const originalState = await Bun.file(statePath).text();
  const originalGenerated = await Bun.file(generatedPath).text();
  const state = GenerationStateDocumentSchema.parse(JSON.parse(originalState));
  state.relationshipRefreshedAt = "2026-01-01T00:00:00.000Z";
  await Bun.write(statePath, `${JSON.stringify(state, null, 2)}\n`);

  const packageDir = `${repoDir}/packages/glitter-context`;
  await runCommand(["bun", "run", "scripts/generate.ts"], { cwd: packageDir });
  await runCommand(
    [
      "bunx",
      "prettier",
      "--write",
      "data/generation-state.json",
      "src/generated-data.ts",
    ],
    { cwd: packageDir },
  );
  const firstState = await Bun.file(statePath).text();
  const firstGenerated = await Bun.file(generatedPath).text();
  await runCommand(["bun", "run", "scripts/generate.ts"], { cwd: packageDir });
  await runCommand(
    [
      "bunx",
      "prettier",
      "--write",
      "data/generation-state.json",
      "src/generated-data.ts",
    ],
    { cwd: packageDir },
  );
  if (
    (await Bun.file(statePath).text()) !== firstState ||
    (await Bun.file(generatedPath).text()) !== firstGenerated
  ) {
    throw new Error("Glitter context generation is not byte-idempotent");
  }
  const status = await runCommand(["git", "status", "--porcelain"], {
    cwd: repoDir,
    trimStdout: false,
  });
  const changed = status
    .split("\n")
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3));
  const disallowed = changed.filter(
    (path) => !isAllowedGlitterContextRefreshPath(path),
  );
  if (disallowed.length > 0) {
    throw new Error(
      `Glitter context rehearsal changed disallowed paths: ${disallowed.join(", ")}`,
    );
  }
  if (
    isAllowedGlitterContextRefreshPath("packages/temporal/package.json") ||
    !isAllowedGlitterContextRefreshPath(
      "packages/glitter-context/data/style-cards/virmel_style.json",
    )
  ) {
    throw new Error("Glitter context refresh path allowlist is invalid");
  }

  await Bun.write(statePath, originalState);
  await Bun.write(generatedPath, originalGenerated);
  console.error("[rehearsal] glitter-context: idempotence + path scope OK");
}

async function rehearseSnapshotRefresh(repoDir: string): Promise<void> {
  console.error(
    "[rehearsal] snapshot: update-data-dragon --snapshots-only (no install refresh + snapshot test)",
  );
  await runCommand(["bun", "run", "update-data-dragon", "--snapshots-only"], {
    cwd: `${repoDir}/${DATA_PACKAGE}`,
    env: {
      ENVIRONMENT: undefined,
      BUN_INSTALL_CACHE_DIR: botCloneCacheDir(repoDir),
    },
  });
  console.error("[rehearsal] snapshot: snapshot test OK (no install refresh)");
}

async function rehearseGeneratedPreflight(repoDir: string): Promise<void> {
  console.error(
    "[rehearsal] preflight: formatter, diff check, and focused Scout validation",
  );
  await runScoutGeneratedPreflight({
    repoDir,
    changedFiles: [LANE_PRIOR_ARTIFACT],
    runCommand,
  });
  console.error("[rehearsal] preflight: all publication checks passed");
}

async function armedHookNames(repoDir: string): Promise<string[]> {
  const hooksDir = `${repoDir}/.git/hooks`;
  const hookList = await runCommand(["ls", hooksDir], { cwd: repoDir });
  return hookList
    .split("\n")
    .filter((name) => name !== "" && !name.endsWith(".sample"));
}

async function rehearseHookFreeCommit(repoDir: string): Promise<void> {
  console.error("[rehearsal] hooks: rootInstallWithoutHooks");
  await rootInstallWithoutHooks(repoDir);

  const armedAfterInstall = await armedHookNames(repoDir);
  if (armedAfterInstall.length > 0) {
    throw new Error(
      `hook-free install still armed git hooks: ${armedAfterInstall.join(", ")} — ` +
        "did a root `prepare` script run? Bot commits must stay hook-free.",
    );
  }
  console.error("[rehearsal] hooks: no git hooks armed");

  // Simulate an agentic Claude/Codex step (which runs between the pre-install
  // and the final commit in scout-season-refresh.ts)
  // deciding on its own to run a plain `bun install`. In the 2026-07-12
  // scout-season-refresh-weekly failure this armed lefthook via the root
  // `prepare` script; that script is gone, so today the install must arm
  // NOTHING — this leg catches any prepare/postinstall hook sneaking back in.
  console.error(
    "[rehearsal] hooks: simulating an agentic step's plain `bun install`",
  );
  await runCommand(["bun", "install", "--frozen-lockfile"], { cwd: repoDir });
  const armedAfterPlainInstall = await armedHookNames(repoDir);
  if (armedAfterPlainInstall.length > 0) {
    throw new Error(
      `plain \`bun install\` armed git hooks: ${armedAfterPlainInstall.join(", ")} — ` +
        "did a root `prepare`/`postinstall` script sneak back in? Bot commits must stay hook-free.",
    );
  }

  // An agentic step can still arm hooks explicitly — AGENTS.md tells every dev
  // session to run `bunx lefthook install` — so arm them the way an agent
  // would and prove disarmGitHooks undoes it before the bot-style commit.
  console.error(
    "[rehearsal] hooks: simulating an agentic step's `bunx lefthook install`",
  );
  await runCommand(["bunx", "lefthook", "install"], { cwd: repoDir });
  const armedAfterLefthookInstall = await armedHookNames(repoDir);
  if (armedAfterLefthookInstall.length === 0) {
    throw new Error(
      "expected `bunx lefthook install` to arm git hooks — if lefthook no " +
        "longer arms hooks, the canary's premise is stale and needs " +
        "re-deriving from the real bug.",
    );
  }
  console.error(
    `[rehearsal] hooks: confirmed armed (${armedAfterLefthookInstall.join(", ")}) — now disarming`,
  );

  await disarmGitHooks(repoDir);
  const armedAfterDisarm = await armedHookNames(repoDir);
  if (armedAfterDisarm.length > 0) {
    throw new Error(
      `disarmGitHooks left hooks armed: ${armedAfterDisarm.join(", ")}`,
    );
  }
  console.error("[rehearsal] hooks: disarmGitHooks removed the armed hooks");

  console.error("[rehearsal] hooks: prettier --write on the season changelog");
  await runCommand(["bunx", "prettier", "--write", CHANGELOG_FILE], {
    cwd: repoDir,
  });
  const changelogStatus = await runCommand(
    ["git", "status", "--porcelain", "--", CHANGELOG_FILE],
    { cwd: repoDir },
  );
  if (changelogStatus !== "") {
    throw new Error(
      `prettier is not byte-stable on ${CHANGELOG_FILE}: ${changelogStatus}`,
    );
  }

  console.error("[rehearsal] hooks: bot-style commit of a scout file");
  const seasonsPath = `${repoDir}/${SEASONS_FILE}`;
  const original = await Bun.file(seasonsPath).text();
  await Bun.write(seasonsPath, `${original}// rehearsal canary\n`);
  await runCommand(["git", "add", "--", SEASONS_FILE], { cwd: repoDir });
  const commitOutput = await runCommand(
    ["git", "commit", "-m", "rehearsal: bot commit canary"],
    { cwd: repoDir },
  );
  if (/lefthook/i.test(commitOutput)) {
    throw new Error(`lefthook ran during the bot commit:\n${commitOutput}`);
  }
  console.error("[rehearsal] hooks: commit succeeded without pre-commit hooks");
}

async function rehearseCrdImportsEnvironment(repoDir: string): Promise<void> {
  // homelab-crd-imports-daily runs `bun run update-imports` in the cdk8s
  // package, which spawns the bare `cdk8s` bin — it must resolve from the
  // package's cdk8s-cli devDependency after the hook-free root install
  // (isolated linker → per-package node_modules/.bin). The import itself is
  // deliberately NOT rehearsed (needs network + cluster CRDs).
  console.error("[rehearsal] crd-imports: cdk8s bin resolves in the clone");
  const cdk8sBin = `${repoDir}/packages/homelab/src/cdk8s/node_modules/.bin/cdk8s`;
  if (!(await Bun.file(cdk8sBin).exists())) {
    throw new Error(
      `cdk8s bin missing at ${cdk8sBin} — did the cdk8s-cli devDependency ` +
        "leave packages/homelab/src/cdk8s? homelab-crd-imports-daily's " +
        "update-imports spawn would fail with ENOENT.",
    );
  }
  const updateImportsScript = `${repoDir}/packages/homelab/src/cdk8s/scripts/update-imports.ts`;
  if (!(await Bun.file(updateImportsScript).exists())) {
    throw new Error(
      `update-imports script missing at ${updateImportsScript} — ` +
        "homelab-crd-imports-daily's `bun run update-imports` would fail.",
    );
  }
  console.error("[rehearsal] crd-imports: environment OK");
}

async function rehearseQueueWindowsEnvironment(repoDir: string): Promise<void> {
  console.error("[rehearsal] queue-windows: verifying catalog + script");
  const windowsJson = `${repoDir}/packages/scout-for-lol/packages/data/src/model/competitions/queue-windows.json`;
  if (!(await Bun.file(windowsJson).exists())) {
    throw new Error(
      `queue-windows.json missing at ${windowsJson} — ` +
        "scout-queue-windows-daily's GENERATED_PATHS diff check would " +
        "never fire and the update CLI would fail to rewrite the catalog.",
    );
  }
  const backendPackageJson: unknown = await Bun.file(
    `${repoDir}/packages/scout-for-lol/packages/backend/package.json`,
  ).json();
  const parsed = z
    .object({ scripts: z.record(z.string(), z.string()) })
    .safeParse(backendPackageJson);
  if (!parsed.success || !("update-queue-windows" in parsed.data.scripts)) {
    throw new Error(
      "backend package.json no longer declares the update-queue-windows " +
        "script — scout-queue-windows-daily's `bun run --filter` spawn " +
        "would fail.",
    );
  }
  console.error("[rehearsal] queue-windows: environment OK");
}

async function rehearsePokeemeraldDataEnvironment(
  repoDir: string,
): Promise<void> {
  // dpp-pokeemerald-data-daily runs the data and knowledge generators, which
  // read immutable pins from their language-neutral source manifests.
  // Assert the pin parses and every path the activity touches exists. The
  // network fetch itself is deliberately NOT rehearsed.
  console.error("[rehearsal] dpp-data: pin + generator + output paths");
  const dppRoot = `${repoDir}/packages/discord-plays-pokemon`;
  const upstream: unknown = await Bun.file(
    `${dppRoot}/wasm-src/upstream.json`,
  ).json();
  if (
    typeof upstream !== "object" ||
    upstream === null ||
    !("commit" in upstream) ||
    typeof upstream.commit !== "string" ||
    !/^[0-9a-f]{40}$/.test(upstream.commit)
  ) {
    throw new Error(
      "Valid pin not found in packages/discord-plays-pokemon/wasm-src/" +
        "upstream.json — the data generators would throw.",
    );
  }
  const requiredPaths = [
    `${dppRoot}/scripts/generate-species-data.ts`,
    `${dppRoot}/scripts/generate-map-names.ts`,
    `${dppRoot}/scripts/generate-battle-data.ts`,
    `${dppRoot}/scripts/generate-knowledge.ts`,
    `${dppRoot}/packages/backend/src/game/events/generated/species.ts`,
    `${dppRoot}/packages/backend/src/game/spatial/generated/map-names.ts`,
    `${dppRoot}/packages/backend/src/game/battle/generated/move-names.ts`,
    `${dppRoot}/packages/backend/src/game/battle/generated/item-names.ts`,
  ];
  for (const path of requiredPaths) {
    if (!(await Bun.file(path).exists())) {
      throw new Error(
        `dpp-pokeemerald-data-daily path missing in the tree: ${path}`,
      );
    }
  }
  const knowledgeRoot = `${dppRoot}/knowledge`;
  await runCommand(["test", "-d", knowledgeRoot], { cwd: repoDir });
  const knowledgeFile = await runCommand(
    ["find", knowledgeRoot, "-type", "f", "-print", "-quit"],
    { cwd: repoDir },
  );
  if (knowledgeFile.length === 0) {
    throw new Error(
      "dpp-pokeemerald-data-daily knowledge corpus has no generated files",
    );
  }
  console.error("[rehearsal] dpp-data: environment OK");
}

async function rehearseShowcaseEnvironment(repoDir: string): Promise<void> {
  // scout-showcase-refresh-weekly runs generate-marketing-showcase.ts in the
  // scout backend against the curated manifest. installScoutWorkspace is
  // already rehearsed (leg 1); assert the manifest and generator paths the
  // activity hard-codes still exist. The S3 reads are deliberately NOT
  // rehearsed (need live scout-prod).
  console.error("[rehearsal] showcase: manifest + generator paths");
  const requiredPaths = [
    `${repoDir}/packages/scout-for-lol/showcase/marketing-showcase.manifest.json`,
    `${repoDir}/packages/scout-for-lol/packages/backend/scripts/generate-marketing-showcase.ts`,
    `${repoDir}/packages/scout-for-lol/packages/frontend/src/data/generated/scout-showcase-assets.json`,
  ];
  for (const path of requiredPaths) {
    if (!(await Bun.file(path).exists())) {
      throw new Error(
        `scout-showcase-refresh-weekly path missing in the tree: ${path}`,
      );
    }
  }
  console.error("[rehearsal] showcase: environment OK");
}

async function main(): Promise<void> {
  const { repoDir, baselineFiles } = parseArgs(process.argv.slice(2));
  const baselinePaths = await readBaselinePaths(baselineFiles);
  await ensureScratchGitRepo(repoDir, baselinePaths);
  await rehearseScoutWorkspace(repoDir);
  await rehearseGlitterContextRefresh(repoDir);
  await rehearseSnapshotRefresh(repoDir);
  await rehearseGeneratedPreflight(repoDir);
  await rehearseHookFreeCommit(repoDir);
  await rehearseCrdImportsEnvironment(repoDir);
  await rehearseQueueWindowsEnvironment(repoDir);
  await rehearsePokeemeraldDataEnvironment(repoDir);
  await rehearseShowcaseEnvironment(repoDir);
  console.error("[rehearsal] all canaries passed");
}

void (async (): Promise<void> => {
  try {
    await main();
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
})();
