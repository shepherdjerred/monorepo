import { submitProducer } from "@shepherdjerred/root-scripts/lib/merge-producer.ts";
import { runCommand } from "./scout-season-refresh-git.ts";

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
