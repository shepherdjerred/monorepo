import { submitProducer } from "@shepherdjerred/root-scripts/lib/merge-producer.ts";
import {
  runCommand as defaultRunCommand,
  type GitCommandRunner,
} from "#activities/scout/scout-season-refresh-git.ts";
import { z } from "zod/v4";
const AutoMergeStateSchema = z.enum(["true", "false"]);

async function readPrAutoMergeArmed(input: {
  repoDir: string;
  repoSlug: string;
  prUrl: string;
  ghToken: string;
  commandRunner: GitCommandRunner;
}): Promise<boolean> {
  const raw = await input.commandRunner(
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
      env: { GH_TOKEN: input.ghToken },
      redactOutput: true,
      operation: "pr-read-auto-merge",
    },
  );
  return AutoMergeStateSchema.parse(raw) === "true";
}

async function ensurePrAutoMergeDisabled(input: {
  repoDir: string;
  repoSlug: string;
  prUrl: string;
  ghToken: string;
  commandRunner: GitCommandRunner;
}): Promise<false> {
  let lastError = new Error("Failed to disable PR auto-merge");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const armed = await readPrAutoMergeArmed(input);
      if (!armed) {
        return false;
      }
      await input.commandRunner(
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
          env: { GH_TOKEN: input.ghToken },
          redactOutput: true,
          operation: "pr-disable-auto-merge",
        },
      );
      if (!(await readPrAutoMergeArmed(input))) {
        return false;
      }
      lastError = new Error(
        `Auto-merge remained enabled on ${input.prUrl} after --disable-auto`,
      );
    } catch (error: unknown) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError;
}

export async function configureRemediationPrAutoMerge(input: {
  headSha?: string;
  repoDir: string;
  repoSlug: string;
  prUrl: string;
  ghToken: string;
  autoMerge: boolean;
  commandRunner?: GitCommandRunner;
}): Promise<boolean> {
  const commandRunner = input.commandRunner ?? defaultRunCommand;
  if (!input.autoMerge) {
    return ensurePrAutoMergeDisabled({ ...input, commandRunner });
  }

  try {
    if (
      input.repoSlug === "shepherdjerred/monorepo" &&
      (await submitProducer({
        producer: "link-rot",
        pr: input.prUrl,
        githubToken: input.ghToken,
        headSha: input.headSha,
      }))
    )
      return true;
    await commandRunner(
      [
        "gh",
        "pr",
        "merge",
        "--repo",
        input.repoSlug,
        "--auto",
        "--squash",
        input.prUrl,
      ],
      {
        cwd: input.repoDir,
        env: { GH_TOKEN: input.ghToken },
        redactOutput: true,
        operation: "pr-enable-auto-merge",
      },
    );
    return true;
  } catch (error: unknown) {
    console.warn(
      JSON.stringify({
        level: "warning",
        component: "codex-pr-remediation",
        msg: "Failed to configure auto-merge on remediation PR; preserving PR for manual review",
        prUrl: input.prUrl,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
}
