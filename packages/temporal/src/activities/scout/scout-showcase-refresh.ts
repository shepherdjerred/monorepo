import { Context } from "@temporalio/activity";
import { z } from "zod/v4";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import {
  createGitHubAppInstallationToken,
  resolveGitHubAppSlug,
} from "#lib/github-app-token.ts";
import { OpenPrListItemSchema } from "#activities/data-dragon/data-dragon-pr.ts";
import { runCommand } from "#activities/data-dragon/data-dragon-shell.ts";
import {
  installScoutWorkspace,
  withTemporaryMonorepoClone,
} from "#activities/bot-clone.ts";
import { discardFormattingOnlyChanges } from "./scout-generated-preflight.ts";
import {
  ShowcaseAssetFileSchema,
  discardShowcaseImageNoise,
} from "./scout-image-drift.ts";
import {
  changedFilesInPaths,
  getUnifiedDiff,
  isGeneratedAtOnlyDiff,
  openSeasonRefreshPr,
} from "./scout-season-refresh-git.ts";

const REPO_URL = "https://github.com/shepherdjerred/monorepo.git";
const REPO_SLUG = "shepherdjerred/monorepo";
const MAIN_BRANCH = "main";
const SCOUT_ROOT = "packages/scout-for-lol";
const BACKEND_ROOT = `${SCOUT_ROOT}/packages/backend`;
const MANIFEST_PATH = `${SCOUT_ROOT}/showcase/marketing-showcase.manifest.json`;
const SHOWCASE_OUT_DIR = `${SCOUT_ROOT}/packages/frontend/public/generated/scout-showcase`;
export const SHOWCASE_ASSET_INDEX_PATH = `${SCOUT_ROOT}/packages/frontend/src/data/generated/scout-showcase-assets.json`;
const BUCKET = "scout-prod";
// The ONLY paths this job is allowed to stage.
const GENERATED_PATHS = [SHOWCASE_OUT_DIR, SHOWCASE_ASSET_INDEX_PATH];

const ShowcasePrListSchema = z.array(
  OpenPrListItemSchema.extend({
    state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  }),
);

type ShowcasePrListItem = z.infer<typeof ShowcasePrListSchema>[number];

export type ExistingShowcasePr = {
  state: "open" | "closed";
  url: string;
};

export type ScoutShowcaseRefreshResult = {
  changedFiles: string[];
  contentHash?: string | undefined;
  branchName: string | undefined;
  commitHash: string | undefined;
  prUrl: string | undefined;
  outcome:
    | "pr-created"
    | "pr-already-open"
    | "pr-already-closed"
    | "no-diff"
    | "timestamp-only-no-pr";
};

export function showcaseBranchName(contentHash: string): string {
  return `chore/scout-showcase-refresh-${contentHash}`;
}

/**
 * Deterministic 12-hex content hash over the changed showcase files.
 * Strips the ephemeral `generatedAt` timestamp from the asset index so two
 * weekly runs producing identical assets map to the exact same branch name.
 */
export async function showcaseContentHash(
  repoDir: string,
  changedFiles: readonly string[],
): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const path of [...changedFiles].toSorted()) {
    const file = Bun.file(`${repoDir}/${path}`);
    if (!(await file.exists())) {
      hasher.update(`${path}\0deleted\0`);
      continue;
    }
    if (path === SHOWCASE_ASSET_INDEX_PATH) {
      const rawIndex: unknown = JSON.parse(await file.text());
      const parsed = ShowcaseAssetFileSchema.parse(rawIndex);
      const stableIndex = Object.fromEntries(
        Object.entries(parsed).filter(([key]) => key !== "generatedAt"),
      );
      hasher.update(`${path}\0${JSON.stringify(stableIndex)}\0`);
      continue;
    }
    hasher.update(`${path}\0`);
    hasher.update(await file.bytes());
    hasher.update("\0");
  }
  return hasher.digest("hex").slice(0, 12);
}

function isAuthenticatedShowcasePr(
  pr: ShowcasePrListItem,
  match: { base: string; branch: string; appSlug: string },
): boolean {
  return (
    pr.baseRefName === match.base &&
    pr.headRefName === match.branch &&
    !pr.isCrossRepository &&
    pr.author.is_bot &&
    pr.author.login.replace(/^app\//, "").replace(/\[bot\]$/, "") ===
      match.appSlug
  );
}

/**
 * Look up whether this bot already opened an open or unmerged-closed PR for
 * the exact content-hashed `branch`. Merged PRs are ignored so a later revert
 * can still refresh; closed unmerged PRs suppress re-proposing a declined diff.
 */
export async function findExistingShowcasePr(input: {
  repoDir: string;
  repoSlug: string;
  mainBranch: string;
  branch: string;
  token: string;
  run?: typeof runCommand;
  resolveAppSlug?: typeof resolveGitHubAppSlug;
}): Promise<ExistingShowcasePr | undefined> {
  const run = input.run ?? runCommand;
  const appSlug = await (input.resolveAppSlug ?? resolveGitHubAppSlug)();
  const output = await run(
    [
      "gh",
      "pr",
      "list",
      "--repo",
      input.repoSlug,
      "--state",
      "all",
      "--head",
      input.branch,
      "--json",
      "state,title,url,baseRefName,headRefName,isCrossRepository,author",
    ],
    {
      cwd: input.repoDir,
      env: { GH_TOKEN: input.token },
      redactOutput: true,
    },
  );
  const rawPrs: unknown = JSON.parse(output);
  const prs = ShowcasePrListSchema.parse(rawPrs).filter((pr) =>
    isAuthenticatedShowcasePr(pr, {
      base: input.mainBranch,
      branch: input.branch,
      appSlug,
    }),
  );
  const openPr = prs.find((pr) => pr.state === "OPEN");
  if (openPr !== undefined) {
    return { state: "open", url: openPr.url };
  }
  const closedPr = prs.find((pr) => pr.state === "CLOSED");
  if (closedPr !== undefined) {
    return { state: "closed", url: closedPr.url };
  }
  return undefined;
}

export type ScoutShowcaseRefreshActivities =
  typeof scoutShowcaseRefreshActivities;

export const scoutShowcaseRefreshActivities = {
  /**
   * Regenerate the committed marketing showcase assets (WebP images + asset index)
   * from the curated manifest against the scout-prod bucket and, if they
   * drifted beyond visual noise and the generatedAt timestamp — and the exact
   * diff has not already been opened or declined — open a PR. Deterministic
   * (no agent). A NoSuchKey failure means an S3 object the manifest references
   * is gone — the scout-image-gc showcase exemption should prevent that; if it
   * fires anyway, re-curate the manifest with
   * packages/scout-for-lol/scripts/discover-marketing-showcase.ts.
   */
  async refreshScoutShowcase(): Promise<ScoutShowcaseRefreshResult> {
    const start = Date.now();

    // Heartbeat every 10s while the long subprocesses (clone, installs, the
    // S3 downloads + discord-screenshot renders) run. Pairs with the
    // activity's heartbeatTimeout in workflows/scout-showcase-refresh.ts.
    return await withActivityHeartbeat(
      {
        intervalMs: 10_000,
        heartbeat: () => {
          Context.current().heartbeat({
            phase: "refreshScoutShowcase",
            elapsedMs: Date.now() - start,
          });
        },
      },
      async () => {
        const s3Endpoint = Bun.env["S3_ENDPOINT"];
        if (s3Endpoint === undefined || s3Endpoint === "") {
          throw new Error(
            "S3_ENDPOINT is required for the scout showcase refresh (mapped to AWS_ENDPOINT_URL_S3 for the generator's SDK default chain)",
          );
        }

        const { token: githubToken } = await createGitHubAppInstallationToken();
        return await withTemporaryMonorepoClone(
          {
            prefix: "scout-showcase-refresh-",
            repoUrl: REPO_URL,
            branch: MAIN_BRANCH,
          },
          async ({ tempDir, repoDir }) => {
            // Installs the root workspace once without hooks, then builds the shared
            // producers Scout imports (see bot-clone.ts).
            await installScoutWorkspace(repoDir);

            await runCommand(
              [
                "bun",
                "run",
                "scripts/generate-marketing-showcase.ts",
                "--manifest",
                `${repoDir}/${MANIFEST_PATH}`,
                "--out",
                `${repoDir}/${SHOWCASE_OUT_DIR}`,
                "--asset-index",
                `${repoDir}/${SHOWCASE_ASSET_INDEX_PATH}`,
                "--bucket",
                BUCKET,
              ],
              {
                cwd: `${repoDir}/${BACKEND_ROOT}`,
                // createS3Client() uses the AWS SDK default chain + forcePathStyle;
                // the worker's SeaweedFS endpoint arrives via AWS_ENDPOINT_URL_S3
                // (SDK v3 honors it natively). Mirrors the lane-priors env wiring.
                env: { AWS_ENDPOINT_URL_S3: s3Endpoint },
              },
            );

            let files = await changedFilesInPaths(repoDir, GENERATED_PATHS);
            await discardFormattingOnlyChanges({
              repoDir,
              changedFiles: files,
              component: "scout-showcase-refresh",
            });
            await discardShowcaseImageNoise({
              repoDir,
              changedFiles: files,
              assetIndexPath: `${repoDir}/${SHOWCASE_ASSET_INDEX_PATH}`,
              component: "scout-showcase-refresh",
            });
            files = await changedFilesInPaths(repoDir, GENERATED_PATHS);
            if (files.length === 0) {
              return {
                changedFiles: [],
                contentHash: undefined,
                branchName: undefined,
                commitHash: undefined,
                prUrl: undefined,
                outcome: "no-diff",
              };
            }

            // The generator stamps generatedAt on every run; a timestamp-only diff
            // means the S3 sources and rendered composites are unchanged.
            if (files.length === 1 && files[0] === SHOWCASE_ASSET_INDEX_PATH) {
              const diff = await getUnifiedDiff(repoDir, [
                SHOWCASE_ASSET_INDEX_PATH,
              ]);
              if (isGeneratedAtOnlyDiff(diff)) {
                return {
                  changedFiles: [],
                  contentHash: undefined,
                  branchName: undefined,
                  commitHash: undefined,
                  prUrl: undefined,
                  outcome: "timestamp-only-no-pr",
                };
              }
            }

            const contentHash = await showcaseContentHash(repoDir, files);
            const branch = showcaseBranchName(contentHash);
            const existingPr = await findExistingShowcasePr({
              repoDir,
              repoSlug: REPO_SLUG,
              mainBranch: MAIN_BRANCH,
              branch,
              token: githubToken,
            });
            if (existingPr !== undefined) {
              const outcome =
                existingPr.state === "open"
                  ? "pr-already-open"
                  : "pr-already-closed";
              console.warn(
                JSON.stringify({
                  level: "info",
                  msg: "Skipped scout showcase PR creation for existing content hash",
                  component: "scout-showcase-refresh",
                  contentHash,
                  branch,
                  prState: existingPr.state,
                  prUrl: existingPr.url,
                }),
              );
              return {
                changedFiles: files,
                contentHash,
                branchName: branch,
                commitHash: undefined,
                prUrl: existingPr.url,
                outcome,
              };
            }

            const title =
              "chore(scout-for-lol): refresh marketing showcase assets";
            const body = [
              "Automated marketing-showcase refresh from Temporal",
              "(`scout-showcase-refresh-weekly`).",
              "",
              "Regenerated the committed showcase WebP assets + asset index from the",
              "curated manifest against the scout-prod bucket — usually after a",
              "report-renderer change or a manifest re-curation. Review the image",
              "diffs visually before merging.",
              "",
              `Content hash: ${contentHash}`,
              `Changed files: ${String(files.length)}`,
              "",
              ...files.slice(0, 30).map((f) => `- ${f}`),
              files.length > 30
                ? `- …and ${String(files.length - 30)} more`
                : "",
            ]
              .filter((line) => line !== "")
              .join("\n");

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
              contentHash,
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
