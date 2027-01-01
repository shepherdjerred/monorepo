import {
  ChallengeProgressSchema,
  type ChallengeProgress,
} from "@scout-for-lol/data";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import { viewerGuildIds, type ViewerScope } from "#src/lib/viewer/scope.ts";
import { prisma } from "#src/database/index.ts";
import { personalChallengesEnabled } from "#src/progression/challenges/access.ts";
import { parseProgressionJson } from "#src/progression/json.ts";

export type HomeChallenge = {
  runId: string;
  title: string;
  summary: string;
  /** Steps of the challenge done, out of `total`. */
  done: number;
  total: number;
};

/** "1 of 3": the top of the progress tree as a count of what is done. */
export function challengeCounts(progress: ChallengeProgress): {
  done: number;
  total: number;
} {
  if (progress.kind === "boolean") {
    return {
      done: progress.children.filter((child) => child.completed).length,
      total: progress.children.length,
    };
  }
  return {
    done: Math.min(Math.floor(progress.current), progress.target),
    total: progress.target,
  };
}

async function challengesOnFor(viewer: ViewerScope): Promise<boolean> {
  if (viewer.audience !== "server") {
    return await personalChallengesEnabled({
      id: viewer.accountId,
      discordId: viewer.discordId,
    });
  }
  const enabled = await Promise.all(
    viewerGuildIds(viewer).map((server) =>
      isPolicyEnabled("challenge_runs_enabled", { server }),
    ),
  );
  return enabled.some(Boolean);
}

/**
 * The viewer's most recently updated active challenge run, from PostgreSQL.
 * `null` when challenge runs are off in all the viewer's servers, or the
 * viewer has no active run, or the run has no evaluated snapshot yet.
 */
export async function readHomeChallenge(
  viewer: ViewerScope,
): Promise<HomeChallenge | null> {
  if (!(await challengesOnFor(viewer))) return null;
  const run = await prisma.challengeRun.findFirst({
    where: {
      ownerId: viewer.accountId,
      runState: "active",
      currentSnapshotId: { not: null },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    include: { templateVersion: true },
  });
  const snapshotId = run?.currentSnapshotId;
  if (run === null || snapshotId === null || snapshotId === undefined)
    return null;
  const snapshot = await prisma.challengeRunSnapshot.findUniqueOrThrow({
    where: { id: snapshotId },
    select: { progressJson: true },
  });
  return {
    runId: run.id,
    title: run.templateVersion.title,
    summary: run.templateVersion.summary,
    ...challengeCounts(
      parseProgressionJson(snapshot.progressJson, ChallengeProgressSchema),
    ),
  };
}
