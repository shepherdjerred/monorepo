import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import { z } from "zod";
import {
  fetchUpstream,
  MergeTrainRejectedError,
  readUpstreamJson,
  upstreamStatusError,
} from "#src/errors.ts";
import type { FetchLike } from "#src/http.ts";
import { parseMergeTrainBranch } from "#src/pipeline/merge/train-ref.ts";
import type { Pipeline } from "#src/schemas.ts";
import { verifyTrainMember } from "./merge-train-member.ts";
import { resolveMergeTrainPaths } from "./merge-train-paths.ts";

const REPOSITORY = "shepherdjerred/monorepo";
const SHA_RE = /^[a-f0-9]{40}$/u;
const MAX_TRAIN_MEMBERS = 30;
const GITHUB_API_TIMEOUT_MS = 10_000;

const TRAILER_TRAIN_ID_RE = /^Merge-Train: (?<id>MT-[1-9]\d*)$/u;
const TRAILER_ATTEMPT_RE = /^Train-Attempt: (?<attempt>[1-9]\d*)$/u;
const TRAILER_BASE_SHA_RE = /^Base-Sha: (?<sha>[a-f0-9]{40})$/u;
const TRAILER_MEMBER_PR_RE =
  /^Member-PR: #(?<pr>[1-9]\d*)@(?<headSha>[a-f0-9]{40})$/u;

const GitCommitSchema = z.object({
  sha: z.string().regex(SHA_RE),
  message: z.string(),
  parents: z.array(z.object({ sha: z.string().regex(SHA_RE) })),
});

export type MergeTrainMember = {
  readonly pr: number;
  readonly headSha: string;
};

export type MergeTrainSelection = {
  readonly trainId: string;
  readonly attempt: number;
  readonly baseSha: string;
  readonly members: readonly MergeTrainMember[];
  readonly credentialless: boolean;
  readonly isolatedCache: boolean;
  readonly paths: readonly string[] | undefined;
};

export type ParsedTrainTrailers = {
  readonly trainId: string;
  readonly attempt: number;
  readonly baseSha: string;
  readonly members: readonly MergeTrainMember[];
};

type TrailerAccumulator = {
  trainId: string | undefined;
  attempt: number | undefined;
  baseSha: string | undefined;
  readonly members: MergeTrainMember[];
  readonly seenPrs: Set<number>;
};

function parsePositiveInt(raw: string, label: string): number {
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new MergeTrainRejectedError(`Invalid ${label}`);
  }
  return parsed;
}

function setOnce<T>(current: T | undefined, next: T, label: string): T {
  if (current !== undefined) {
    throw new MergeTrainRejectedError(`Duplicate ${label} trailer`);
  }
  return next;
}

function applyTrailerLine(state: TrailerAccumulator, line: string): void {
  const id = TRAILER_TRAIN_ID_RE.exec(line)?.groups?.["id"];
  if (id !== undefined) {
    state.trainId = setOnce(state.trainId, id, "Merge-Train");
    return;
  }
  const attempt = TRAILER_ATTEMPT_RE.exec(line)?.groups?.["attempt"];
  if (attempt !== undefined) {
    state.attempt = setOnce(
      state.attempt,
      parsePositiveInt(attempt, "Train-Attempt trailer"),
      "Train-Attempt",
    );
    return;
  }
  const baseSha = TRAILER_BASE_SHA_RE.exec(line)?.groups?.["sha"];
  if (baseSha !== undefined) {
    state.baseSha = setOnce(state.baseSha, baseSha, "Base-Sha");
    return;
  }
  const member = TRAILER_MEMBER_PR_RE.exec(line)?.groups;
  if (member?.["pr"] !== undefined && member["headSha"] !== undefined) {
    const pr = parsePositiveInt(member["pr"], "Member-PR number");
    if (state.seenPrs.has(pr)) {
      throw new MergeTrainRejectedError(
        `Duplicate Member-PR #${String(pr)} in merge-train commit`,
      );
    }
    state.seenPrs.add(pr);
    state.members.push({ pr, headSha: member["headSha"] });
    return;
  }
  throw new MergeTrainRejectedError(
    "Unexpected trailer line in merge-train commit",
  );
}

export function parseTrainCommitTrailers(message: string): ParsedTrainTrailers {
  const paragraphs = message.replaceAll("\r\n", "\n").trimEnd().split("\n\n");
  if (paragraphs.length < 2) {
    throw new MergeTrainRejectedError(
      "Merge-train commit is missing trailer block",
    );
  }
  const lines = (paragraphs.at(-1) ?? "")
    .split("\n")
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    throw new MergeTrainRejectedError("Merge-train commit trailer block empty");
  }

  const state: TrailerAccumulator = {
    trainId: undefined,
    attempt: undefined,
    baseSha: undefined,
    members: [],
    seenPrs: new Set<number>(),
  };
  for (const line of lines) {
    applyTrailerLine(state, line);
  }

  if (
    state.trainId === undefined ||
    state.attempt === undefined ||
    state.baseSha === undefined ||
    state.members.length === 0 ||
    state.members.length > MAX_TRAIN_MEMBERS
  ) {
    throw new MergeTrainRejectedError(
      "Incomplete or out-of-bounds merge-train commit trailers",
    );
  }

  return {
    trainId: state.trainId,
    attempt: state.attempt,
    baseSha: state.baseSha,
    members: state.members,
  };
}

function createAuthenticatedFetch(
  token: string,
  request: FetchLike,
): FetchLike {
  return (url) =>
    request(url, {
      redirect: "error",
      signal: AbortSignal.timeout(GITHUB_API_TIMEOUT_MS),
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2026-03-10",
      },
    });
}

async function readGitHubJson(
  authenticated: FetchLike,
  path: string,
  label: string,
): Promise<unknown> {
  const response = await fetchUpstream(
    "github",
    `GitHub merge-train ${label} lookup failed`,
    () => authenticated(`https://api.github.com${path}`),
  );
  if (response.status === 404 || response.status === 422) {
    throw new MergeTrainRejectedError(
      `Merge-train ${label} not found (HTTP ${String(response.status)})`,
    );
  }
  if (!response.ok) {
    throw upstreamStatusError(
      "github",
      response,
      `GitHub merge-train ${label} lookup failed with HTTP ${String(response.status)}`,
    );
  }
  return readUpstreamJson(
    "github",
    response,
    `GitHub merge-train ${label} lookup failed`,
  );
}

function assertMergeTrainPush(
  pipeline: Pipeline,
  release: MergeRelease,
): { readonly id: string; readonly attempt: number } {
  const branchRef = parseMergeTrainBranch(pipeline.branch);
  if (
    branchRef === undefined ||
    release.stage === "prepared" ||
    pipeline.from_fork ||
    pipeline.event !== "push" ||
    pipeline.ref !== `refs/heads/${pipeline.branch}` ||
    pipeline.sender !== release.appLogin ||
    pipeline.author !== release.appLogin
  ) {
    throw new MergeTrainRejectedError(
      "Merge-train verification requires a signed merge-app push to a valid train ref",
    );
  }
  if (!SHA_RE.test(pipeline.commit)) {
    throw new MergeTrainRejectedError("Invalid merge-train commit SHA");
  }
  return branchRef;
}

async function readVerifiedTrainTrailers(
  authenticated: FetchLike,
  commitSha: string,
  branchRef: { readonly id: string; readonly attempt: number },
): Promise<ParsedTrainTrailers> {
  const rawCommit = await readGitHubJson(
    authenticated,
    `/repos/${REPOSITORY}/git/commits/${commitSha}`,
    "commit",
  );
  const parsedCommit = GitCommitSchema.safeParse(rawCommit);
  if (!parsedCommit.success) {
    throw new MergeTrainRejectedError("Malformed GitHub git commit object");
  }
  const commit = parsedCommit.data;
  const parent = commit.parents[0];
  if (
    parent === undefined ||
    commit.sha !== commitSha ||
    commit.parents.length !== 1
  ) {
    throw new MergeTrainRejectedError(
      "Merge-train commit must have exactly one parent matching baseSha",
    );
  }

  const trailers = parseTrainCommitTrailers(commit.message);
  if (
    trailers.trainId !== branchRef.id ||
    trailers.attempt !== branchRef.attempt ||
    trailers.baseSha !== parent.sha
  ) {
    throw new MergeTrainRejectedError(
      "Merge-train commit trailers do not match ref identity or parent SHA",
    );
  }
  return trailers;
}

/**
 * Verifies a signed `push` to `merge-train/MT-<N>-a<attempt>` originated by
 * the configured Merge App, validates its single-parent commit trailers and
 * every open same-repo member PR against the PR trust and approval policy, and
 * resolves the cumulative diff against `baseSha`.
 */
export async function mergeTrainSelection(
  pipeline: Pipeline,
  token: string,
  request: FetchLike = fetch,
  release: MergeRelease = MERGE_RELEASE,
): Promise<MergeTrainSelection> {
  const branchRef = assertMergeTrainPush(pipeline, release);
  const authenticated = createAuthenticatedFetch(token, request);
  const trailers = await readVerifiedTrainTrailers(
    authenticated,
    pipeline.commit,
    branchRef,
  );

  const [trusts, paths] = await Promise.all([
    Promise.all(
      trailers.members.map((member) =>
        verifyTrainMember({
          member,
          pipeline,
          readJson: (path, label) => readGitHubJson(authenticated, path, label),
          reject: (message) => new MergeTrainRejectedError(message),
          request,
          token,
          release,
        }),
      ),
    ),
    resolveMergeTrainPaths({
      repository: REPOSITORY,
      baseSha: trailers.baseSha,
      headSha: pipeline.commit,
      members: trailers.members,
      authenticated,
    }),
  ]);
  const credentialless = trusts.some((trust) => trust.credentialless);
  const isolatedCache = trusts.some((trust) => trust.isolatedCache);
  return {
    trainId: trailers.trainId,
    attempt: trailers.attempt,
    baseSha: trailers.baseSha,
    members: trailers.members,
    credentialless,
    isolatedCache,
    paths,
  };
}
