#!/usr/bin/env bun
/**
 * Run release-please to create release PRs and cut GitHub releases.
 *
 * Runs the package-owned release-please CLI, authed by the GitHub App token
 * minted from env creds.
 *
 * Pipeline order: release-pr → refine → github-release.
 * The refine step runs Codex SDK with GPT-5.6 Luna through llm-gateway using
 * scripts/prompts/refine-release-please.md. It
 * rewrites the just-generated CHANGELOG entries into a consumer-focused view
 * and pushes a cleanup commit to the release PR. It exits 0 with a status
 * envelope when there is no open release PR or nothing to refine.
 *
 * Usage:
 *   bun scripts/release/release.ts [--dry-run] [--phase release-notes|github-release]
 *
 * Env: GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY,
 *      LLM_GATEWAY_URL, LLM_GATEWAY_API_KEY, LLM_GATEWAY_HOST (refine step)
 */

import { requireEnv, run } from "../lib/run.ts";
import { setupGitAuth } from "../lib/github-auth.ts";
import {
  classifyAllPackageReleases,
  type PackageReleaseDecision,
} from "../lib/npm-release-eligibility.ts";
import {
  fetchReleaseTarget,
  openRefinerCheckout,
  openReleaseHistory,
} from "./release-history.ts";
import { runReleaseRefiner } from "../lib/release-refiner.ts";
import { runMain } from "../lib/transient.ts";
import {
  runReleasePlease,
  type ReleasePleaseTarget,
} from "@shepherdjerred/release-tools/runner";
import { readMaintenancePr } from "../lib/maintenance-pr.ts";

const MONOREPO_REPO = "shepherdjerred/monorepo";
const repository = `https://github.com/${MONOREPO_REPO}.git`;

function printReleaseDecisions(
  decisions: readonly PackageReleaseDecision[],
): void {
  for (const decision of decisions) {
    const state = decision.eligible ? "eligible" : "excluded";
    const reason =
      decision.reasons.length === 0
        ? "no consumer-facing changes"
        : decision.reasons.join("; ");
    console.log(
      `--- npm release policy: ${decision.packageName} ${state} ` +
        `(since ${decision.latestTag}; ${reason})`,
    );
  }
}

/** Repo root = two levels up from scripts/release/. */
function repoRoot(): string {
  return new URL("../..", import.meta.url).pathname;
}

/**
 * Resolve the exact main revision this release-please phase will read, and
 * classify npm eligibility at that same revision.
 *
 * `history` is the throwaway blobless repository that holds the release tags
 * and the target (see `openReleaseHistory`), not the depth-one CI workspace.
 *
 * The runner calls this after its clone completes for each phase. Neither
 * cloning nor CHANGELOG refinement belongs inside the guarded revision window.
 * Eligibility, manifest reads, and mutations still share one exact revision;
 * any subsequent main movement continues to fail closed.
 */
async function resolveReleaseTarget(
  history: string,
  env: Record<string, string>,
): Promise<ReleasePleaseTarget> {
  const targetBranchSha = await fetchReleaseTarget(history, env);
  const releaseDecisions = await classifyAllPackageReleases(
    history,
    "refs/remotes/origin/main",
    env,
  );
  printReleaseDecisions(releaseDecisions);
  return {
    targetBranchSha,
    excludedPaths: releaseDecisions
      .filter((decision) => !decision.eligible)
      .map((decision) => decision.packagePath),
  };
}

function usage(): never {
  console.error(
    "Usage: bun scripts/release/release.ts [--dry-run] [--phase release-notes|github-release]",
  );
  process.exit(1);
}

async function main(): Promise<void> {
  const argv = new Set(Bun.argv.slice(2));
  if (argv.has("--help") || argv.has("-h")) {
    usage();
  }
  const dryRun = argv.has("--dry-run");
  const phaseIndex = Bun.argv.indexOf("--phase");
  const phase = phaseIndex === -1 ? "all" : Bun.argv[phaseIndex + 1];
  if (
    phase !== "all" &&
    phase !== "release-notes" &&
    phase !== "github-release"
  ) {
    throw new Error("Expected --phase release-notes or github-release");
  }

  console.log(`--- release-please${dryRun ? " (dry run)" : ""}`);
  if (dryRun) {
    console.log(
      `DRYRUN: would run phase ${phase} against ${MONOREPO_REPO} (target-branch=main).`,
    );
    return;
  }

  const root = repoRoot();
  const auth = await setupGitAuth(root);
  const env = auth.env;
  // The canonical CI checkout is depth-one and intentionally uses --no-tags.
  // Fetch the authoritative package tags before the fail-closed eligibility
  // preflight, into a blobless repository of their own rather than the
  // checkout, which they would fill with about a gigabyte of history.
  const history = await openReleaseHistory(root, env).catch(
    async (error: unknown) => {
      await auth.cleanup();
      throw error;
    },
  );

  try {
    const releasePr =
      phase === "github-release"
        ? undefined
        : await readMaintenancePr("release-please--branches--main", env);
    let maintenanceDeferred = releasePr?.isDraft === false;
    if (phase !== "github-release" && releasePr?.isDraft === false) {
      console.log(
        "Release PR is ready; retaining its head until merge or close",
      );
    }
    if (phase !== "github-release" && releasePr?.isDraft !== false) {
      // Validate the inference credential before release-please mutates the PR.
      // The refiner's only inference credential is its llm-gateway virtual key.
      const gateway = {
        url: requireEnv("LLM_GATEWAY_URL"),
        apiKey: requireEnv("LLM_GATEWAY_API_KEY"),
        caller: "ci-release-refiner",
        host: requireEnv("LLM_GATEWAY_HOST"),
      };
      // Codex runs tool calls through a login shell. Verify that exact boundary,
      // not only this process's mise-aware PATH, before release-please mutates a PR.
      await run(["/bin/bash", "-lc", "gh --version"], {
        cwd: root,
        capture: true,
      });

      await runReleasePlease({
        phase: "release-pr",
        token: auth.token,
        repoUrl: repository,
        targetBranch: "main",
        resolveTarget: () => resolveReleaseTarget(history.path, env),
        canUpdateDraft: async () => {
          const current = await readMaintenancePr(
            "release-please--branches--main",
            env,
          );
          return current?.isDraft !== false;
        },
      });

      // Refine the just-generated CHANGELOGs. The prompt is the source of truth
      // for the agent's behavior; it exits 0 with a status envelope when there
      // is no open release PR, no bumped packages, or nothing to refine.
      // The agent runs arbitrary git/gh commands non-interactively. Its write
      // access is bounded by the fixed, code-reviewed prompt, the GitHub App
      // token's repo scope, and the externally isolated ephemeral CI pod.
      // There is no provider or model fallback.
      console.log("--- refine CHANGELOGs");
      const prompt = await Bun.file(
        new URL("../prompts/refine-release-please.md", import.meta.url)
          .pathname,
      ).text();
      const provider = await runReleaseRefiner({
        root,
        prompt,
        openCheckout: (expectedHead) =>
          openRefinerCheckout({
            history: history.path,
            repository,
            expectedHead,
            env,
          }),
        // auth.env carries GH_TOKEN + the GIT_ASKPASS helper the agent's
        // git clone/push needs (the old helper's withAskpass: true).
        env,
        gateway,
      });
      console.log(`--- CHANGELOG refinement complete (provider=${provider})`);
      maintenanceDeferred = provider === "deferred";
    }

    // Resolve independently after this phase's clone, beyond refinement.
    if (phase !== "release-notes") {
      await runReleasePlease({
        phase: "github-release",
        token: auth.token,
        repoUrl: repository,
        targetBranch: "main",
        resolveTarget: () => resolveReleaseTarget(history.path, env),
      });
    }
    console.log("--- release-please complete");
    if (phase === "release-notes")
      console.log(
        `CI_MAINTENANCE_RESULT ${JSON.stringify({ status: maintenanceDeferred ? "deferred" : "completed" })}`,
      );
  } finally {
    await history.cleanup();
    await auth.cleanup();
  }
}

await runMain(main);
