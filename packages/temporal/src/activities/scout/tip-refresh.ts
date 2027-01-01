import { llmChildEnvironment } from "#activities/agent/agent-task-env.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Context } from "@temporalio/activity";
import { z } from "zod/v4";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { installScoutWorkspace } from "#activities/bot-clone.ts";
import { captureCommand } from "#activities/command-runner.ts";
import { runCommand } from "#activities/data-dragon/data-dragon-shell.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import {
  GENERATED_MAIN_BRANCH,
  GENERATED_REPO_SLUG,
  changedAllowedFiles,
  cloneMainForGeneratedRefresh,
  publishGeneratedRefresh,
} from "./generated-refresh.ts";
import { runScoutGeneratedPreflight } from "./scout-generated-preflight.ts";
import {
  DataDragonTipVersion,
  ScoutTipPatchSchema,
  ScoutTipSummarySchema,
  newerDataDragonVersion,
  type ScoutTipPatch,
  type ScoutTipRefreshResult,
} from "#shared/scout/tip-refresh-contract.ts";

const DATA_ROOT = "packages/scout-for-lol/packages/data";
const TIP_DIRECTORY = DATA_ROOT + "/src/tips/generated";
const TIP_INDEX = TIP_DIRECTORY + "/index.json";
const TIP_CHAMPIONS = TIP_DIRECTORY + "/champions";
const TIP_PROGRESS =
  DATA_ROOT + "/scripts/pipeline/patch-refresh-progress.json";
const VERSION_PATH = DATA_ROOT + "/src/data-dragon/assets/version.json";
const VersionFile = z.object({ version: DataDragonTipVersion });

export type ScoutTipRefreshActivities = typeof scoutTipRefreshActivities;

export const scoutTipRefreshActivities = {
  async readScoutTipsPublishedDataDragonVersion(): Promise<DataDragonTipVersion> {
    const url = `https://raw.githubusercontent.com/${GENERATED_REPO_SLUG}/${GENERATED_MAIN_BRANCH}/${VERSION_PATH}`;
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(
        `Unable to read the version landed on main (HTTP ${String(response.status)})`,
      );
    }
    return VersionFile.parse(await response.json()).version;
  },

  async scoutTipPatchNotesAvailable(
    version: DataDragonTipVersion,
  ): Promise<boolean> {
    const [season, patch] = DataDragonTipVersion.parse(version).split(".");
    const notes = `${String(Number(season) + 10)}.${String(patch)}.html`;
    const url = `https://raw.githubusercontent.com/${GENERATED_REPO_SLUG}/${GENERATED_MAIN_BRANCH}/${DATA_ROOT}/patch-notes-archive/${notes}`;
    const response = await fetch(url, {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404) return false;
    if (!response.ok) {
      throw new Error(
        `Unable to read the committed patch notes (HTTP ${String(response.status)})`,
      );
    }
    return true;
  },

  async refreshScoutTipsForPatch(
    input: ScoutTipPatch,
  ): Promise<ScoutTipRefreshResult> {
    const config = ScoutTipPatchSchema.parse(input);
    const { cancellationSignal } = Context.current();
    const tempDir = await mkdtemp(`${tmpdir()}/scout-tip-refresh-`);
    const repoDir = `${tempDir}/monorepo`;
    const summaryPath = `${tempDir}/summary.json`;
    return await withActivityHeartbeat(
      {
        intervalMs: 10_000,
        heartbeat: () => {
          Context.current().heartbeat({
            dataDragonVersion: config.dataDragonVersion,
          });
        },
      },
      async () => {
        try {
          const { token: githubToken } =
            await createGitHubAppInstallationToken();
          const gitEnv = await cloneMainForGeneratedRefresh({
            tempDir,
            repoDir,
            githubToken,
          });
          const dataDragonVersion = VersionFile.parse(
            await Bun.file(`${repoDir}/${VERSION_PATH}`).json(),
          ).version;
          if (
            dataDragonVersion !== config.dataDragonVersion ||
            !newerDataDragonVersion(
              dataDragonVersion,
              config.afterDataDragonVersion,
            )
          ) {
            return {
              outcome: "skipped",
              reason: "version-changed",
              dataDragonVersion,
            };
          }
          const source = await runCommand(["git", "rev-parse", "HEAD"], {
            cwd: repoDir,
          });
          await installScoutWorkspace(repoDir);
          cancellationSignal.throwIfAborted();

          const result = await captureCommand(
            [
              "bun",
              "scripts/pipeline/patch-refresh.ts",
              "--model",
              config.model,
              "--max-cost-usd",
              config.maxCostUsd.toString(),
              "--summary-path",
              summaryPath,
            ],
            {
              cwd: `${repoDir}/${DATA_ROOT}`,
              env: llmChildEnvironment("temporal-scout-tips-batch"),
              signal: cancellationSignal,
            },
          );
          if (result.exitCode !== 0) {
            // Generation stderr may contain provider request material. Keep it out
            // of Temporal history and do not retry an Activity after a possible charge.
            throw new Error(
              `Scout tip generator failed (exit ${String(result.exitCode)})`,
            );
          }

          const summary = ScoutTipSummarySchema.parse(
            await Bun.file(summaryPath).json(),
          );
          if (summary.spentUsd > config.maxCostUsd) {
            throw new Error("Scout tip generator exceeded the approved budget");
          }
          const changed = () =>
            changedAllowedFiles(
              repoDir,
              [TIP_INDEX, TIP_PROGRESS],
              "Scout tip refresh",
              [TIP_CHAMPIONS],
            );
          let files = await changed();
          if (files.length === 0) {
            return {
              outcome: "skipped",
              reason: "no-diff",
              dataDragonVersion,
              summary,
              changedFiles: 0,
            };
          }
          await runScoutGeneratedPreflight({ repoDir, changedFiles: files });
          files = await changed();
          if (files.length === 0) {
            return {
              outcome: "skipped",
              reason: "no-diff",
              dataDragonVersion,
              summary,
              changedFiles: 0,
            };
          }
          cancellationSignal.throwIfAborted();

          const body = [
            "## Why",
            "Keep published Scout tips aligned with the game facts after a Data Dragon patch lands.",
            "",
            "## What",
            `Refreshed existing tips for Data Dragon ${dataDragonVersion} from \`${source}\`. Model: ${config.model}. The generator refreshed published units affected by committed patch notes.`,
            "",
            "## Demo",
            `Kept ${String(summary.current)} units as-is, regenerated ${String(summary.generated)} across ${String(files.length)} changed files. ${String(summary.dropped)} dropped and ${String(summary.notStarted)} unfinished units retain existing data.`,
            "",
            "## Verification",
            `Validated generated tips and passed formatting preflight. Ran ${String(summary.modelCalls)} model calls for $${summary.spentUsd.toFixed(4)} against the approved $${config.maxCostUsd.toFixed(2)} cap.`,
          ].join("\n");
          const published = await publishGeneratedRefresh({
            producer: "scout-tips",
            repoDir,
            githubToken,
            gitEnv,
            branch: `chore/scout-tips-${dataDragonVersion}`,
            title: `chore(scout-for-lol): refresh tips for Data Dragon ${dataDragonVersion}`,
            body,
            files,
            changedFiles: files,
            onAutoMergeFailure: (prUrl) => () => {
              console.warn("Scout tip PR auto-merge setup failed", { prUrl });
            },
          });
          return {
            outcome: published.outcome,
            reason: published.reason,
            dataDragonVersion,
            summary,
            changedFiles: files.length,
            prUrl: published.prUrl,
            autoMergeConfigured: published.autoMergeConfigured,
          };
        } finally {
          await rm(tempDir, { recursive: true, force: true });
        }
      },
    );
  },
};
