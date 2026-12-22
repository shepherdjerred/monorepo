import { z } from "zod/v4";
import { submitProducer } from "@shepherdjerred/root-scripts/lib/merge-producer.ts";
import { runCommand } from "./scout-season-refresh-git.ts";

const AutoMergeStateSchema = z.enum(["true", "false"]);

export async function submitQueueWindow({
  repoDir,
  prUrl,
  githubToken,
  commitHash,
}: {
  repoDir: string;
  prUrl: string;
  githubToken: string;
  commitHash: string;
}) {
  const submitted = await submitProducer({
    producer: "scout-queue-windows",
    pr: prUrl,
    githubToken,
    headSha: commitHash,
  });
  if (!submitted)
    await runCommand(
      [
        "gh",
        "pr",
        "merge",
        "--repo",
        "shepherdjerred/monorepo",
        "--auto",
        "--squash",
        prUrl,
      ],
      {
        cwd: repoDir,
        env: { GH_TOKEN: githubToken },
        redactOutput: true,
        operation: "pr-enable-auto-merge",
      },
    );
}

/**
 * Enable auto-merge for additive-only proposals, or disable any previously
 * armed auto-merge when a reused proposal now contains close edits requiring
 * human confirmation.
 */
export async function reconcileQueueWindowAutoMerge(input: {
  readonly autoMerge: boolean;
  readonly repoDir: string;
  readonly repoSlug: string;
  readonly prUrl: string;
  readonly githubToken: string;
  readonly commitHash: string;
}): Promise<boolean> {
  if (input.autoMerge) {
    try {
      await submitQueueWindow(input);
      return true;
    } catch (error: unknown) {
      // Non-fatal: the PR still exists and can be merged manually.
      console.error(
        `scout queue-windows PR auto-merge setup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }
  const autoMergeState = AutoMergeStateSchema.parse(
    await runCommand(
      [
        "gh",
        "pr",
        "view",
        input.prUrl,
        "--repo",
        input.repoSlug,
        "--json",
        "autoMergeRequest",
        "--jq",
        ".autoMergeRequest != null",
      ],
      {
        cwd: input.repoDir,
        env: { GH_TOKEN: input.githubToken },
        redactOutput: true,
        operation: "pr-read-auto-merge",
      },
    ),
  );
  if (autoMergeState === "true") {
    await runCommand(
      [
        "gh",
        "pr",
        "merge",
        input.prUrl,
        "--repo",
        input.repoSlug,
        "--disable-auto",
      ],
      {
        cwd: input.repoDir,
        env: { GH_TOKEN: input.githubToken },
        redactOutput: true,
        operation: "pr-disable-auto-merge",
      },
    );
  }
  return true;
}
