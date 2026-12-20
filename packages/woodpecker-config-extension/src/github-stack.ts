import { readMergeStack } from "@shepherdjerred/ops-model/merge-stack.ts";
import { z } from "zod";
import {
  authorizePipeline,
  requiresPrHeadApproval,
} from "#src/authorization.ts";
import {
  hasExactHeadApproval,
  pullRequestNumber,
} from "#src/github-approval.ts";
import { changedFilesSince } from "#src/github-compare.ts";
import type { FetchLike } from "#src/http.ts";
import type { Pipeline } from "#src/schemas.ts";
import type { StackVerification } from "#src/pipeline/merge/stack.ts";
import { cacheTrustDomain } from "#src/pipeline/cache-trust-domain.ts";

const repository = "shepherdjerred/monorepo";
const main = z.object({
  object: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/u) }),
});

export type StackSelection = {
  readonly credentialless: boolean;
  readonly isolatedCache?: boolean;
  readonly verification?: StackVerification;
  readonly paths?: readonly string[] | undefined;
};

function matchesPipeline(
  pipeline: Pipeline,
  current: { headSha: string; headRef: string; baseRef: string } | undefined,
) {
  return (
    current !== undefined &&
    current.headSha === pipeline.commit &&
    current.baseRef === pipeline.branch &&
    pipeline.refspec === current.headRef + ":" + current.baseRef
  );
}

/** The signed pipeline identifies the current actor and head. Only GitHub's
 * registered, same-repository chain can establish a cumulative comparison. */
export async function stackSelection(
  pipeline: Pipeline,
  token: string,
  request: FetchLike = fetch,
): Promise<StackSelection | undefined> {
  const pr = pullRequestNumber(pipeline);
  const authenticated: FetchLike = (url) =>
    request(url, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        accept: "application/vnd.github+json",
        authorization: "Bearer " + token,
      },
    });
  async function read(path: string): Promise<unknown> {
    const res = await authenticated("https://api.github.com" + path);
    if (!res.ok)
      throw new Error(
        "GitHub stack lookup failed with HTTP " + String(res.status),
      );
    return res.json();
  }
  const stack = await readMergeStack(pr, read);
  if (stack?.trunk !== "main") return;
  const index = stack.members.findIndex((member) => member.pr === pr);
  const current = stack.members[index];
  if (
    current === undefined ||
    !matchesPipeline(pipeline, current) ||
    stack.members.length > 15
  ) {
    throw new Error("GitHub stack and signed PR head do not match");
  }
  // A trusted top PR cannot launder a hosted automation ancestor into a
  // credentialed build. Apply its exact-head approval policy independently.
  let isolatedCache = false;
  for (const member of stack.members.slice(0, index)) {
    const inherited: Pipeline = {
      ...pipeline,
      author: member.author,
      sender: "",
      commit: member.headSha,
      ref: "refs/pull/" + String(member.pr) + "/head",
      branch: member.baseRef,
      refspec: member.headRef + ":" + member.baseRef,
    };
    const auth = authorizePipeline(inherited);
    if (!auth.allowed) throw new Error("Untrusted GitHub stack member");
    if (
      cacheTrustDomain({
        proposal: true,
        credentialless: false,
        authorization: auth,
        pipeline: inherited,
      }) === "pull-request"
    )
      isolatedCache = true;
    if (
      requiresPrHeadApproval(inherited, auth.actorClass) &&
      !(await hasExactHeadApproval(inherited, {
        token,
        repo: repository,
        reviewer: "shepherdjerred",
        fetchImpl: request,
      }))
    )
      return { credentialless: true };
  }
  if (index !== stack.members.length - 1)
    return { credentialless: false, isolatedCache };
  // Stack metadata records a historical base. Bind the cumulative check to
  // today's main tip, with ancestry independently checked in the checkout.
  const base = main.parse(
    await read("/repos/" + repository + "/git/ref/heads/main"),
  ).object.sha;
  const paths = await changedFilesSince(
    repository,
    base,
    current.headSha,
    authenticated,
  );
  return {
    credentialless: false,
    isolatedCache,
    verification: {
      base,
      members: stack.members.map(({ pr: number, headSha }) => ({
        pr: number,
        headSha,
      })),
    },
    paths:
      paths === undefined
        ? undefined
        : [...new Set([...paths, ...pipeline.changed_files])],
  };
}
