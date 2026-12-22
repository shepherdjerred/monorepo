import { ApplicationFailure } from "@temporalio/common";
import {
  MERGE_TRAIN_BRANCH_PREFIX,
  MERGE_TRAIN_STAGING_PREFIX,
  MergeTrainListSchema,
  type MergeTrainList,
  type MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import { z } from "zod";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { log } from "#observability/log.ts";
import {
  getMergeHub,
  mergeAppTokenRequest,
  MergeWorkerCredentialsSchema,
} from "./merge-shared.ts";

const REPOSITORY = "shepherdjerred/monorepo";
const GITHUB_API_ROOT = `https://api.github.com/repos/${REPOSITORY}`;

/**
 * Grace window before deleting an orphan merge-train ref. Avoids racing with
 * freshly assembled refs or in-flight status transitions while still clearing
 * leaked refs quickly on the 15-minute reaper schedule.
 */
export const ORPHAN_TRAIN_REF_MIN_AGE_MS = 15 * 60 * 1000;

/** Upper bound on ref deletions per sweep to stay well within GitHub rate limits. */
export const ORPHAN_TRAIN_REF_REAP_LIMIT = 50;

const TRAIN_REF_RE =
  /^refs\/heads\/(?<branch>(?:merge-train|merge-train-staging)\/(?<id>MT-[1-9]\d{0,15})-a(?<attempt>[1-9]\d{0,9}))$/u;

const TERMINAL_SORTED_STATES: ReadonlySet<MergeTrainStatus["state"]> = new Set([
  "merged",
  "bisected",
  "failed",
  "cancelled",
]);

const GitRefEntrySchema = z.object({
  ref: z.string(),
  object: z.object({
    sha: z.string().regex(/^[a-f0-9]{40}$/u),
    type: z.string(),
  }),
});

const GitCommitDateSchema = z.object({
  committer: z.object({ date: z.iso.datetime() }).optional(),
  author: z.object({ date: z.iso.datetime() }).optional(),
});

const ReaperCredentialsSchema = MergeWorkerCredentialsSchema.omit({
  MERGE_WOODPECKER_TOKEN: true,
});

export type GitRefEntry = {
  ref: string;
  sha: string;
};

export type ParsedMergeTrainRef = {
  ref: string;
  branch: string;
  trainId: string;
  attempt: number;
  sha: string;
};

export type AgedOrphanTrainRef = ParsedMergeTrainRef & {
  committedAt: Date;
};

export type OrphanTrainRefReapResult = {
  deletedRefs: string[];
  skippedRefs: string[];
  keptActiveRefs: string[];
  deferredRefs: number;
};

export type OrphanTrainRefReaperClient = {
  listTrains: () => Promise<MergeTrainList | null>;
  listTrainRefs: () => Promise<GitRefEntry[]>;
  readCommitDate: (sha: string) => Promise<Date | null>;
  deleteBranchRef: (branch: string) => Promise<"deleted" | "gone">;
};

export function parseMergeTrainRef(
  entry: GitRefEntry,
): ParsedMergeTrainRef | null {
  const match = TRAIN_REF_RE.exec(entry.ref);
  const branch = match?.groups?.["branch"];
  const trainId = match?.groups?.["id"];
  const attemptRaw = match?.groups?.["attempt"];
  if (
    branch === undefined ||
    trainId === undefined ||
    attemptRaw === undefined
  ) {
    return null;
  }
  const attempt = Number(attemptRaw);
  if (!Number.isSafeInteger(attempt) || attempt <= 0) return null;
  return { ref: entry.ref, branch, trainId, attempt, sha: entry.sha };
}

/**
 * Pure selection of orphan merge-train refs eligible for age verification.
 *
 * Never selects a ref belonging to an active (non-terminal) train's current or
 * newer attempt. When Hub's train list is truncated, non-terminal trains sort
 * first in `readTrainList`, so unknown train IDs are only treated as terminal
 * if at least one closed terminal state appears in the returned page;
 * otherwise unknown train IDs fail closed and are kept.
 */
export function selectCandidateOrphanTrainRefs(
  refs: readonly GitRefEntry[],
  trains: MergeTrainList,
): {
  candidates: ParsedMergeTrainRef[];
  keptActiveRefs: string[];
  skippedRefs: string[];
} {
  const trainsById = new Map(trains.items.map((train) => [train.id, train]));
  const allActiveTrainsPresent =
    trains.truncated !== true ||
    trains.items.some((train) => TERMINAL_SORTED_STATES.has(train.state));

  const candidates: ParsedMergeTrainRef[] = [];
  const keptActiveRefs: string[] = [];
  const skippedRefs: string[] = [];

  for (const entry of refs) {
    const parsed = parseMergeTrainRef(entry);
    if (parsed === null) {
      skippedRefs.push(`${entry.ref} (unrecognized)`);
      continue;
    }
    const train = trainsById.get(parsed.trainId);
    if (train !== undefined) {
      if (!train.terminal && parsed.attempt >= train.attempt) {
        keptActiveRefs.push(parsed.branch);
        continue;
      }
      candidates.push(parsed);
      continue;
    }
    if (!allActiveTrainsPresent) {
      keptActiveRefs.push(parsed.branch);
      continue;
    }
    candidates.push(parsed);
  }
  return { candidates, keptActiveRefs, skippedRefs };
}

export function planOrphanTrainRefDeletions(
  candidates: readonly AgedOrphanTrainRef[],
  now: Date,
  limit = ORPHAN_TRAIN_REF_REAP_LIMIT,
): {
  toDelete: AgedOrphanTrainRef[];
  tooYoung: string[];
  deferredRefs: number;
} {
  const eligible: AgedOrphanTrainRef[] = [];
  const tooYoung: string[] = [];
  for (const candidate of candidates) {
    if (
      now.getTime() - candidate.committedAt.getTime() >
      ORPHAN_TRAIN_REF_MIN_AGE_MS
    ) {
      eligible.push(candidate);
    } else {
      tooYoung.push(candidate.branch);
    }
  }
  const ordered = eligible.toSorted(
    (a, b) =>
      a.committedAt.getTime() - b.committedAt.getTime() ||
      a.branch.localeCompare(b.branch),
  );
  const toDelete = ordered.slice(0, limit);
  return {
    toDelete,
    tooYoung,
    deferredRefs: Math.max(0, ordered.length - toDelete.length),
  };
}

export async function reapOrphanMergeTrainRefsWithClient(
  client: OrphanTrainRefReaperClient,
  now: Date,
  heartbeat: (progress: Record<string, unknown>) => void = () => {
    // No-op outside an Activity.
  },
): Promise<OrphanTrainRefReapResult> {
  const trains = await client.listTrains();
  if (trains === null) {
    return {
      deletedRefs: [],
      skippedRefs: ["trains-endpoint-unavailable"],
      keptActiveRefs: [],
      deferredRefs: 0,
    };
  }
  const refs = await client.listTrainRefs();
  const { candidates, keptActiveRefs, skippedRefs } =
    selectCandidateOrphanTrainRefs(refs, trains);

  const aged: AgedOrphanTrainRef[] = [];
  for (const candidate of candidates) {
    const committedAt = await client.readCommitDate(candidate.sha);
    if (committedAt === null) {
      skippedRefs.push(`${candidate.branch} (commit-unavailable)`);
      continue;
    }
    aged.push({ ...candidate, committedAt });
    heartbeat({ phase: "inspect", branch: candidate.branch });
  }

  const plan = planOrphanTrainRefDeletions(aged, now);
  for (const branch of plan.tooYoung) {
    skippedRefs.push(`${branch} (young)`);
  }

  const deletedRefs: string[] = [];
  for (const candidate of plan.toDelete) {
    const outcome = await client.deleteBranchRef(candidate.branch);
    if (outcome === "deleted") {
      deletedRefs.push(candidate.branch);
    } else {
      skippedRefs.push(`${candidate.branch} (gone)`);
    }
    heartbeat({ phase: "delete", branch: candidate.branch, outcome });
  }

  return {
    deletedRefs,
    skippedRefs,
    keptActiveRefs,
    deferredRefs: plan.deferredRefs,
  };
}

export type OrphanTrainRefReaperDeps = {
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  mint?: typeof createGitHubAppInstallationToken;
  release?: MergeRelease;
  now?: () => Date;
  heartbeat?: (progress: Record<string, unknown>) => void;
};

function createGitHubReaperClient(input: {
  token: string;
  workerToken: string;
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request: (url: string, init: RequestInit) => Promise<Response>;
}): OrphanTrainRefReaperClient {
  const ghHeaders = {
    Authorization: `Bearer ${input.token}`,
    "X-GitHub-Api-Version": "2026-03-10",
  };
  const ghFetch = (path: string, method: "GET" | "DELETE" = "GET") =>
    input.request(`${GITHUB_API_ROOT}${path}`, {
      method,
      headers: ghHeaders,
      redirect: "error",
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(25_000)]),
    });

  return {
    async listTrains() {
      const data = await getMergeHub({
        env: input.env,
        signal: input.signal,
        request: input.request,
        path: "/api/merge/internal/v1/trains",
        label: "Merge train list",
        token: input.workerToken,
        allowNotFound: true,
      });
      return data === null ? null : MergeTrainListSchema.parse(data);
    },
    async listTrainRefs() {
      const results: GitRefEntry[] = [];
      for (const prefix of [
        MERGE_TRAIN_BRANCH_PREFIX,
        MERGE_TRAIN_STAGING_PREFIX,
      ]) {
        const response = await ghFetch(`/git/matching-refs/heads/${prefix}`);
        if (response.status === 404) continue;
        if (!response.ok) {
          throw new Error(
            `GitHub matching-refs for ${prefix} failed (HTTP ${String(response.status)})`,
          );
        }
        const entries = z.array(GitRefEntrySchema).parse(await response.json());
        for (const entry of entries) {
          if (entry.object.type === "commit") {
            results.push({ ref: entry.ref, sha: entry.object.sha });
          }
        }
      }
      return results;
    },
    async readCommitDate(sha: string) {
      const response = await ghFetch(`/git/commits/${sha}`);
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new Error(
          `GitHub commit lookup ${sha} failed (HTTP ${String(response.status)})`,
        );
      }
      const parsed = GitCommitDateSchema.parse(await response.json());
      const rawDate = parsed.committer?.date ?? parsed.author?.date;
      return rawDate === undefined ? null : new Date(rawDate);
    },
    async deleteBranchRef(branch: string) {
      const response = await ghFetch(`/git/refs/heads/${branch}`, "DELETE");
      if (response.status === 204) return "deleted";
      if (response.status === 404 || response.status === 422) return "gone";
      throw new Error(
        `GitHub delete ref ${branch} failed (HTTP ${String(response.status)})`,
      );
    },
  };
}

export async function reapOrphanMergeTrainRefsImpl(
  deps: OrphanTrainRefReaperDeps,
): Promise<OrphanTrainRefReapResult> {
  const release = deps.release ?? MERGE_RELEASE;
  if (release.stage !== "active") {
    return {
      deletedRefs: [],
      skippedRefs: ["merge-not-active"],
      keptActiveRefs: [],
      deferredRefs: 0,
    };
  }
  const configured = ReaperCredentialsSchema.safeParse(deps.env);
  if (!configured.success) {
    throw ApplicationFailure.nonRetryable(
      "Incomplete Merge worker credentials for ref reaper",
      "MergeConfigurationError",
    );
  }
  const env = configured.data;
  const request = deps.request ?? fetch;
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(240_000)]);
  const { token } = await (deps.mint ?? createGitHubAppInstallationToken)({
    ...mergeAppTokenRequest(env, request, signal),
    permissions: { contents: "write", pull_requests: "read" },
  });
  const client = createGitHubReaperClient({
    token,
    workerToken: env.MERGE_WORKER_TOKEN,
    env: deps.env,
    signal,
    request,
  });
  const result = await reapOrphanMergeTrainRefsWithClient(
    client,
    (deps.now ?? (() => new Date()))(),
    deps.heartbeat,
  );
  log("info", "Orphan merge-train ref reap completed", result);
  return result;
}
