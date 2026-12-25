import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import type { AgentTurnOutcome } from "#lib/agent-runner/contract.ts";
import { runCommand } from "#activities/scout/scout-season-refresh-git.ts";

export async function createRemediationTestGitRepo(options: {
  prefix: string;
  files: Readonly<Record<string, string>>;
  repoSubdir?: string;
}): Promise<{
  tempDir: string;
  repoDir: string;
  cleanup: () => Promise<void>;
}> {
  const tempDir = await mkdtemp(nodePath.join(tmpdir(), options.prefix));
  const repoDir = `${tempDir}/${options.repoSubdir ?? "repo"}`;
  await mkdir(repoDir, { recursive: true });
  await runCommand(["git", "init", "-b", "main"], { cwd: repoDir });
  // Prevent macOS git fsmonitor daemon IPC stalls in disposable test repos.
  await runCommand(["git", "config", "core.fsmonitor", "false"], {
    cwd: repoDir,
  });
  await runCommand(["git", "config", "user.email", "test@sjer.red"], {
    cwd: repoDir,
  });
  await runCommand(["git", "config", "user.name", "Test Bot"], {
    cwd: repoDir,
  });

  for (const [relativePath, content] of Object.entries(options.files)) {
    const fullPath = `${repoDir}/${relativePath}`;
    await mkdir(nodePath.dirname(fullPath), { recursive: true });
    await Bun.write(fullPath, content);
  }

  await runCommand(["git", "add", "."], { cwd: repoDir });
  await runCommand(["git", "commit", "-m", "init"], { cwd: repoDir });

  return {
    tempDir,
    repoDir,
    cleanup: () => rm(tempDir, { recursive: true, force: true }),
  };
}

export function fakeAgentOutcome(
  finalText = "Updated target files.",
): AgentTurnOutcome {
  return {
    finalText,
    evidenceEvents: [],
    sessionId: "session-1",
    usage: {
      inputTokens: 100,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 50,
      reasoningTokens: 10,
    },
    numTurns: 2,
    generationStarted: true,
    possiblyAppliedEffects: true,
    durationMs: 500,
    eventCount: 4,
    firstEventLatencyMs: 50,
    maxIdleMs: 100,
  };
}
