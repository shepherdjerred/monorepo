import type { MergeRelease } from "@shepherdjerred/ops-model/merge-release.ts";
import { z } from "zod";
import {
  authorizePipeline,
  requiresPrHeadApproval,
} from "#src/authorization.ts";
import { hasExactHeadApproval } from "#src/github-approval.ts";
import type { FetchLike } from "#src/http.ts";
import { cacheTrustDomain } from "#src/pipeline/cache-trust-domain.ts";
import type { Pipeline } from "#src/schemas.ts";

const REPOSITORY = "shepherdjerred/monorepo";
const REVIEWER = "shepherdjerred";
const SHA_RE = /^[a-f0-9]{40}$/u;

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

function isSameRepositoryPull(pull: z.infer<typeof PullSchema>): boolean {
  return (
    pull.head.repo !== null &&
    pull.base.repo !== null &&
    pull.head.repo.id === pull.base.repo.id &&
    (pull.base.repo.full_name === undefined ||
      pull.base.repo.full_name.toLowerCase() === REPOSITORY.toLowerCase())
  );
}

export async function verifyTrainMember(input: {
  readonly member: { readonly pr: number; readonly headSha: string };
  readonly pipeline: Pipeline;
  readonly readJson: (path: string, label: string) => Promise<unknown>;
  readonly reject: (message: string) => Error;
  readonly request: FetchLike;
  readonly token: string;
  readonly release: MergeRelease;
}): Promise<{
  readonly credentialless: boolean;
  readonly isolatedCache: boolean;
}> {
  const { member, pipeline, readJson, reject, request, token, release } = input;
  const rawPull = await readJson(
    `/repos/${REPOSITORY}/pulls/${String(member.pr)}`,
    `member PR #${String(member.pr)}`,
  );
  const parsed = PullSchema.safeParse(rawPull);
  if (!parsed.success) {
    throw reject(
      `Malformed GitHub pull request response for #${String(member.pr)}`,
    );
  }
  const pull = parsed.data;
  if (
    !isSameRepositoryPull(pull) ||
    pull.user === null ||
    pull.number !== member.pr ||
    pull.state !== "open" ||
    pull.merged === true ||
    pull.merged_at != null ||
    pull.head.sha !== member.headSha
  ) {
    throw reject(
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
    throw reject(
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
