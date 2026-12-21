import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import { z } from "zod";
import {
  authorizePipeline,
  requiresPrHeadApproval,
} from "#src/authorization.ts";
import { hasExactHeadApproval } from "#src/github-approval.ts";
import { changedFilesSince } from "#src/github-compare.ts";
import type { FetchLike } from "#src/http.ts";
import { cacheTrustDomain } from "#src/pipeline/cache-trust-domain.ts";
import { parseMergeTrainBranch } from "#src/pipeline/merge/train-ref.ts";
import type { Pipeline } from "#src/schemas.ts";

const REPOSITORY = "shepherdjerred/monorepo";
const REVIEWER = "shepherdjerred";
const SHA_RE = /^[a-f0-9]{40}$/u;
const MAX_TRAIN_MEMBERS = 15;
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

const PullRepoSchema = z
  .object({
    id: z.number().int().positive(),
    full_name: z.string().optional(),
  })
  .nullable();

const PullSchema = z.object({
  number: z.number().int().positive(),
  state: z.string(),
  merged: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  user: z.object({ login: z.string() }).nullable(),
  head: z.object({
    ref: z.string().min(1),
    sha: z.string().regex(SHA_RE),
    repo: PullRepoSchema,
  }),
  base: z.object({
    ref: z.string().min(1),
    sha: z.string().regex(SHA_RE),
    repo: PullRepoSchema,
  }),
});

export class MergeTrainRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MergeTrainRejectedError";
  }
}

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
  const response = await authenticated(`https://api.github.com${path}`);
  if (response.status === 404 || response.status === 422) {
    throw new MergeTrainRejectedError(
      `Merge-train ${label} not found (HTTP ${String(response.status)})`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `GitHub merge-train ${label} lookup failed with HTTP ${String(response.status)}`,
    );
  }
  return response.json();
}

function isSameRepositoryPull(pull: z.infer<typeof PullSchema>): boolean {
  return (
    pull.head.repo !== null &&
    pull.base.repo !== null &&
    pull.head.repo.id === pull.base.repo.id &&
    (pull.base.repo.full_name === undefined ||
      pull.base.repo.full_name.toLowerCase() === REPOSITORY.toLowerCase())
  );
}

async function verifyTrainMember(input: {
  readonly member: MergeTrainMember;
  readonly pipeline: Pipeline;
  readonly authenticated: FetchLike;
  readonly request: FetchLike;
  readonly token: string;
  readonly release: MergeRelease;
}): Promise<{
  readonly credentialless: boolean;
  readonly isolatedCache: boolean;
}> {
  const { member, pipeline, authenticated, request, token, release } = input;
  const rawPull = await readGitHubJson(
    authenticated,
    `/repos/${REPOSITORY}/pulls/${String(member.pr)}`,
    `member PR #${String(member.pr)}`,
  );
  const parsed = PullSchema.safeParse(rawPull);
  if (!parsed.success) {
    throw new MergeTrainRejectedError(
      `Malformed GitHub pull request response for #${String(member.pr)}`,
    );
  }
  const pull = parsed.data;
  const sameRepo = isSameRepositoryPull(pull);
  if (
    !sameRepo ||
    pull.user === null ||
    pull.number !== member.pr ||
    pull.state !== "open" ||
    pull.merged === true ||
    pull.merged_at != null ||
    pull.head.sha !== member.headSha
  ) {
    throw new MergeTrainRejectedError(
      `Merge-train member PR #${String(member.pr)} does not match open same-repo head`,
    );
  }

  const memberPipeline: Pipeline = {
    ...pipeline,
    event: "pull_request",
    author: pull.user.login,
    sender: "",
    commit: pull.head.sha,
    ref: `refs/pull/${String(member.pr)}/head`,
    branch: pull.base.ref,
    refspec: `${pull.head.ref}:${pull.base.ref}`,
    from_fork: false,
    pr_draft: false,
  };
  const auth = authorizePipeline(memberPipeline, release);
  if (!auth.allowed) {
    throw new MergeTrainRejectedError(
      `Untrusted merge-train member PR #${String(member.pr)}: ${auth.reason}`,
    );
  }

  const isolatedCache =
    cacheTrustDomain({
      proposal: true,
      credentialless: false,
      authorization: auth,
      pipeline: memberPipeline,
    }) === "pull-request";

  if (
    requiresPrHeadApproval(memberPipeline, auth.actorClass) &&
    !(await hasExactHeadApproval(memberPipeline, {
      token,
      repo: REPOSITORY,
      reviewer: REVIEWER,
      fetchImpl: request,
    }))
  ) {
    return { credentialless: true, isolatedCache: true };
  }
  return { credentialless: false, isolatedCache };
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

  let credentialless = false;
  let isolatedCache = false;
  for (const member of trailers.members) {
    const trust = await verifyTrainMember({
      member,
      pipeline,
      authenticated,
      request,
      token,
      release,
    });
    if (trust.credentialless) credentialless = true;
    if (trust.isolatedCache) isolatedCache = true;
  }

  const paths = await changedFilesSince(
    REPOSITORY,
    trailers.baseSha,
    pipeline.commit,
    authenticated,
  );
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
