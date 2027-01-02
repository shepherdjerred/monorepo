import type { ScoutPersonalStoreJobKind } from "@scout-for-lol/temporal/personal-store-contracts";
import configuration from "#src/configuration.ts";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { checkPersonalStore } from "#src/league/personal/personal-check.ts";
import {
  createS3PersonalObjectStore,
  type PersonalObjectStore,
} from "#src/league/personal/personal-object-store.ts";
import { sweepPersonalGames } from "#src/league/personal/personal-sweep.ts";
import { createLogger } from "#src/logger.ts";
import {
  personalStoreFailuresTotal,
  personalStoreLastSuccess,
  personalStoreProblems,
  personalStoreUnreadableGames,
} from "#src/metrics/reports/report-lake.ts";
import { runPersonalBuild } from "#src/report-lake/personal/personal-build.ts";
import { personalLakeDir } from "#src/report-lake/personal/personal-lake.ts";
import { createS3Client } from "#src/storage/s3-client.ts";

const logger = createLogger("personal-store-job");

/** Rows of each kind in one pass, and passes in one run. The next run goes on. */
const SWEEP_LIMIT = 500;
const SWEEP_PASSES = 20;

type PersonalStoreJobInput = {
  prisma: ExtendedPrismaClient;
  objects: PersonalObjectStore;
  lakeDir: string;
  now: () => Date;
  abortSignal?: AbortSignal | undefined;
};

function productionInput(abortSignal: AbortSignal): PersonalStoreJobInput {
  const bucket = configuration.s3BucketName;
  if (bucket === undefined) {
    throw new Error("The personal store needs S3_BUCKET_NAME");
  }
  return {
    prisma,
    objects: createS3PersonalObjectStore(createS3Client(), bucket),
    lakeDir: personalLakeDir(),
    now: () => new Date(),
    abortSignal,
  };
}

/** Run one job on the personal store, and record how it went. */
export async function runPersonalStoreJob(
  kind: ScoutPersonalStoreJobKind,
  abortSignal: AbortSignal,
  input: PersonalStoreJobInput = productionInput(abortSignal),
): Promise<void> {
  try {
    await jobs[kind](input);
    // Temporal has given up on this run by now, so it is no success.
    abortSignal.throwIfAborted();
  } catch (error) {
    personalStoreFailuresTotal.inc({ kind });
    throw error;
  }
  personalStoreLastSuccess.set({ kind }, input.now().getTime() / 1000);
}

const jobs: Record<
  ScoutPersonalStoreJobKind,
  (input: PersonalStoreJobInput) => Promise<void>
> = {
  fold: async (input) => {
    await build("fold", input);
  },
  rebuild: async (input) => {
    await build("rebuild", input);
  },
  sweep,
  check,
};

async function build(
  kind: "fold" | "rebuild",
  input: PersonalStoreJobInput,
): Promise<void> {
  const { unreadable } = await runPersonalBuild(kind, input);
  input.abortSignal?.throwIfAborted();
  personalStoreUnreadableGames.set({ kind }, unreadable);
}

async function sweep(input: PersonalStoreJobInput): Promise<void> {
  const total = { games: 0, requests: 0, files: 0 };
  for (let pass = 0; pass < SWEEP_PASSES; pass += 1) {
    input.abortSignal?.throwIfAborted();
    const swept = await sweepPersonalGames({
      ...input,
      now: input.now(),
      limit: SWEEP_LIMIT,
    });
    total.games += swept.gamesDropped;
    total.requests += swept.requestsExpired;
    total.files += swept.filesDeleted;
    if (!swept.more) break;
  }
  logger.info(
    `Swept ${total.games.toString()} games, ${total.requests.toString()} requests and ${total.files.toString()} files`,
  );
}

async function check(input: PersonalStoreJobInput): Promise<void> {
  const problems = await checkPersonalStore({ ...input, now: input.now() });
  input.abortSignal?.throwIfAborted();
  for (const [problem, count] of Object.entries(problems)) {
    personalStoreProblems.set({ problem }, count);
  }
  logger.info(`Checked the personal store: ${JSON.stringify(problems)}`);
}
