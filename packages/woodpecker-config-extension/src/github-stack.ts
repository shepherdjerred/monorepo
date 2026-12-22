import {
  MergeStackChangedError,
  readMergeStack,
} from "@shepherdjerred/ops-model/merge-stack.ts";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import {
  authorizePipeline,
  requiresPrHeadApproval,
} from "#src/authorization.ts";
import {
  fetchUpstream,
  readUpstreamJson,
  StackSelectionRejectedError,
  StackSelectionSupersededError,
  upstreamStatusError,
} from "#src/errors.ts";
import {
  hasExactHeadApproval,
  parsePullRequestNumber,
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
const unstackedPull = z.object({
  base: z.object({ ref: z.string() }),
  stack: z.null().optional(),
});
const DEFAULT_STACK_RETRY_DELAYS_MS = [1500, 2500] as const;

export type StackSelection = {
  readonly credentialless: boolean;
  readonly isolatedCache?: boolean;
  readonly verification?: StackVerification;
  readonly paths?: readonly string[] | undefined;
};

export type StackSelectionOptions = {
  readonly retryDelaysMs?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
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

async function retryReadMergeStack(
  pr: number,
  read: (path: string) => Promise<unknown>,
  options: StackSelectionOptions,
) {
  const delays = options.retryDelaysMs ?? DEFAULT_STACK_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? ((ms: number) => pause(ms));
  for (const delayMs of delays) {
    await sleep(delayMs);
    const stack = await readMergeStack(pr, read);
    if (stack !== null) return stack;
  }
  return null;
}

async function isUnstackedToMain(
  pr: number,
  read: (path: string) => Promise<unknown>,
): Promise<boolean> {
  const live = unstackedPull.safeParse(
    await read(`/repos/${repository}/pulls/${String(pr)}`),
  );
  return (
    live.success && live.data.base.ref === "main" && live.data.stack == null
  );
}

async function resolveRegisteredStack(
  pr: number,
  pipeline: Pipeline,
  read: (path: string) => Promise<unknown>,
  options: StackSelectionOptions,
) {
  try {
    const stack = await readMergeStack(pr, read);
    if (stack === null && pipeline.branch !== "main") {
      // git-spice pushes branch refs 1-2s before GitHub finishes registering
      // pull.stack (AI-2013). Re-read briefly so stack gates don't miss the
      // initial push.
      return await retryReadMergeStack(pr, read, options);
    }
    return stack;
  } catch (error: unknown) {
    if (!(error instanceof MergeStackChangedError)) throw error;
    // A PR unstacked back onto main mid-webhook can transiently trip
    // MergeStackChangedError while its live metadata already targets main.
    if (pipeline.branch === "main" && (await isUnstackedToMain(pr, read))) {
      return null;
    }
    // Any other mid-restack inconsistency means this webhook observed a
    // changing stack; treat it as superseded rather than HTTP 500.
    throw new StackSelectionSupersededError(error.message, { cause: error });
  }
}

function createStackReader(authenticated: FetchLike) {
  return async (path: string): Promise<unknown> => {
    const res = await fetchUpstream(
      "github",
      "GitHub stack lookup failed",
      () => authenticated("https://api.github.com" + path),
    );
    if (!res.ok) {
      if (res.status === 404 && /\/stacks\/\d+$/u.test(path)) {
        throw new MergeStackChangedError(
          "GitHub stack disappeared during lookup",
        );
      }
      throw upstreamStatusError(
        "github",
        res,
        "GitHub stack lookup failed with HTTP " + String(res.status),
      );
    }
    return readUpstreamJson("github", res, "GitHub stack lookup failed");
  };
}

async function evaluateStackAncestors(
  pipeline: Pipeline,
  ancestors: readonly {
    readonly pr: number;
    readonly author: string;
    readonly headSha: string;
    readonly headRef: string;
    readonly baseRef: string;
  }[],
  token: string,
  request: FetchLike,
): Promise<{
  readonly credentialless: boolean;
  readonly isolatedCache: boolean;
}> {
  // A trusted top PR cannot launder a hosted automation ancestor into a
  // credentialed build. Apply its exact-head approval policy independently.
  let isolatedCache = false;
  for (const member of ancestors) {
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
    if (!auth.allowed) {
      throw new StackSelectionRejectedError("Untrusted GitHub stack member");
    }
    if (
      cacheTrustDomain({
        proposal: true,
        credentialless: false,
        authorization: auth,
        pipeline: inherited,
      }) === "pull-request"
    ) {
      isolatedCache = true;
    }
    if (
      requiresPrHeadApproval(inherited, auth.actorClass) &&
      !(await hasExactHeadApproval(inherited, {
        token,
        repo: repository,
        reviewer: "shepherdjerred",
        fetchImpl: request,
      }))
    ) {
      return { credentialless: true, isolatedCache };
    }
  }
  return { credentialless: false, isolatedCache };
}

/** The signed pipeline identifies the current actor and head. Only GitHub's
 * registered, same-repository chain can establish a cumulative comparison. */
export async function stackSelection(
  pipeline: Pipeline,
  token: string,
  request: FetchLike = fetch,
  options: StackSelectionOptions = {},
): Promise<StackSelection | undefined> {
  const pr = parsePullRequestNumber(pipeline);
  if (pr === undefined) return;
  const authenticated: FetchLike = (url) =>
    request(url, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        accept: "application/vnd.github+json",
        authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2026-03-10",
      },
    });
  const read = createStackReader(authenticated);
  const stack = await resolveRegisteredStack(pr, pipeline, read, options);
  if (stack?.trunk !== "main") return;
  const index = stack.members.findIndex((member) => member.pr === pr);
  const current = stack.members[index];
  if (current === undefined || !matchesPipeline(pipeline, current)) {
    throw new StackSelectionSupersededError(
      "GitHub stack and signed PR head do not match",
    );
  }
  if (stack.members.length > 15) {
    throw new StackSelectionRejectedError(
      "GitHub stack exceeds maximum size of 15 members",
    );
  }
  const ancestorTrust = await evaluateStackAncestors(
    pipeline,
    stack.members.slice(0, index),
    token,
    request,
  );
  if (ancestorTrust.credentialless) return { credentialless: true };
  if (index !== stack.members.length - 1) {
    return {
      credentialless: false,
      isolatedCache: ancestorTrust.isolatedCache,
    };
  }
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
    isolatedCache: ancestorTrust.isolatedCache,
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
