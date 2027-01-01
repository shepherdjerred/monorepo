import { Context } from "@temporalio/activity";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { runCommand } from "./data-dragon/data-dragon-shell.ts";
import {
  rootInstallWithoutHooks,
  withTemporaryMonorepoClone,
} from "./bot-clone.ts";
import { discardFormattingOnlyChanges } from "./scout/scout-generated-preflight.ts";
import {
  changedFilesInPaths,
  openSeasonRefreshPr,
} from "./scout/scout-season-refresh-git.ts";

const REPO_URL = "https://github.com/shepherdjerred/monorepo.git";
const REPO_SLUG = "shepherdjerred/monorepo";
const MAIN_BRANCH = "main";
const DPP_ROOT = "packages/discord-plays-pokemon";
// The ONLY paths this job is allowed to stage: the committed species, map,
// battle, and knowledge data derived from pinned upstream sources. Steady state
// is no-diff; the job's purpose is the follow-up regen PR the morning after a
// source pin bump merges — hosted (Mend) Renovate cannot run the generators
// inside its own PR.
const GENERATED_PATHS = [
  `${DPP_ROOT}/packages/backend/src/game/events/generated/species.ts`,
  `${DPP_ROOT}/packages/backend/src/game/spatial/generated/map-names.ts`,
  `${DPP_ROOT}/packages/backend/src/game/battle/generated/move-names.ts`,
  `${DPP_ROOT}/packages/backend/src/game/battle/generated/item-names.ts`,
  `${DPP_ROOT}/knowledge`,
];

export type PokeemeraldDataRefreshResult = {
  changedFiles: string[];
  branchName: string | undefined;
  commitHash: string | undefined;
  prUrl: string | undefined;
  outcome: "pr-created" | "no-diff";
};

export type PokeemeraldDataRefreshActivities =
  typeof pokeemeraldDataRefreshActivities;

export const pokeemeraldDataRefreshActivities = {
  /**
   * Regenerate the committed pokeemerald species, map, battle, and knowledge
   * data from pinned sources and, if they drifted, open a PR.
   * Deterministic (no agent): generation is byte-stable against a clean tree.
   */
  async refreshPokeemeraldData(): Promise<PokeemeraldDataRefreshResult> {
    const start = Date.now();
    const id = crypto.randomUUID();

    // Heartbeat every 10s while the subprocesses (clone, bun install, the
    // generator fetches) run. Pairs with the activity's heartbeatTimeout in
    // workflows/dpp-pokeemerald-data-refresh.ts.
    return await withActivityHeartbeat(
      {
        intervalMs: 10_000,
        heartbeat: () => {
          Context.current().heartbeat({
            phase: "refreshPokeemeraldData",
            elapsedMs: Date.now() - start,
          });
        },
      },
      async () => {
        const { token: githubToken } = await createGitHubAppInstallationToken();
        return await withTemporaryMonorepoClone(
          {
            prefix: "dpp-data-refresh-",
            repoUrl: REPO_URL,
            branch: MAIN_BRANCH,
          },
          async ({ tempDir, repoDir }) => {
            // Hook-free root install — the generators only need the workspace's
            // pinned prettier on PATH via bunx.
            await rootInstallWithoutHooks(repoDir);
            await runCommand(["bun", "scripts/generate-species-data.ts"], {
              cwd: `${repoDir}/${DPP_ROOT}`,
            });
            await runCommand(["bun", "scripts/generate-map-names.ts"], {
              cwd: `${repoDir}/${DPP_ROOT}`,
            });
            await runCommand(["bun", "scripts/generate-battle-data.ts"], {
              cwd: `${repoDir}/${DPP_ROOT}`,
            });
            await runCommand(["bun", "scripts/generate-knowledge.ts"], {
              cwd: `${repoDir}/${DPP_ROOT}`,
            });

            let files = await changedFilesInPaths(repoDir, GENERATED_PATHS);
            await discardFormattingOnlyChanges({
              repoDir,
              changedFiles: files,
              component: "dpp-pokeemerald-data-refresh",
            });
            files = await changedFilesInPaths(repoDir, GENERATED_PATHS);
            if (files.length === 0) {
              return {
                changedFiles: [],
                branchName: undefined,
                commitHash: undefined,
                prUrl: undefined,
                outcome: "no-diff",
              };
            }

            const branch = `chore/dpp-pokeemerald-data-refresh-${id.slice(0, 8)}`;
            const title =
              "chore(discord-plays-pokemon): refresh data and knowledge";
            const body = [
              "Automated Pokemon data and knowledge refresh from Temporal",
              "(`dpp-pokeemerald-data-daily`).",
              "",
              "Regenerated the committed species, map, battle, and knowledge data",
              "from pinned upstream sources. This is usually the follow-up to a",
              "merged source-pin bump (hosted Renovate cannot run the generators",
              "itself).",
              "",
              `Changed files: ${String(files.length)}`,
              "",
              ...files.map((f) => `- ${f}`),
            ].join("\n");

            const { commitHash, prUrl } = await openSeasonRefreshPr({
              repoDir,
              tempDir,
              branch,
              title,
              body,
              files: GENERATED_PATHS,
              ghToken: githubToken,
              repoSlug: REPO_SLUG,
              mainBranch: MAIN_BRANCH,
            });

            return {
              changedFiles: files,
              branchName: branch,
              commitHash,
              prUrl,
              outcome: "pr-created",
            };
          },
        );
      },
    );
  },
};
