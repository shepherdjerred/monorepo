import {
  MergeWorkSchema,
  MergeOutcomeSchema,
  type MergeOutcome,
  type MergeWork,
} from "@shepherdjerred/ops-model/merge.ts";
import { z } from "zod";
import { MergeStackChangedError } from "@shepherdjerred/ops-model/merge-stack.ts";
import { GitHubClient } from "#lib/ci/github.ts";
import { MERGE_RELEASE } from "@shepherdjerred/ops-model/merge-release.ts";
import { readMainTip } from "#lib/ci/main.ts";
import { CiObserver } from "#lib/ci/observer.ts";
import {
  submitNativeMerge,
  type PutMerge,
} from "#lib/git-spice/merge-async.ts";
import { WOODPECKER_URL } from "#lib/woodpecker/ci.ts";
import {
  ProducerScopeError,
  verifyCandidate,
  type Verification,
} from "./preflight.ts";
import { reconcile } from "./reconcile.ts";

type Adapter = Verification & { put: PutMerge };

function preflightFailure(error: unknown): MergeOutcome {
  if (error instanceof MergeStackChangedError)
    return {
      kind: "needs-action",
      reason:
        "GitHub stack membership changed. Verify the registered order and refresh this submission.",
    };
  if (error instanceof ProducerScopeError)
    return {
      kind: "unauthorized",
      reason:
        "Producer no longer owns the exact open PR head, bot identity or branch.",
    };
  return error instanceof z.ZodError
    ? {
        kind: "needs-action",
        reason:
          "Invalid provider evidence. Check native membership and required CI metadata.",
      }
    : {
        kind: "pending",
        reason: "Could not verify fresh GitHub and Woodpecker evidence.",
      };
}

/** Hub grants one dispatch after recording a frozen intent. An uncertain write
 * can only transition to read-only reconciliation, including after a crash. */
export async function runMergeWork(
  work: MergeWork,
  io: Adapter,
): Promise<MergeOutcome> {
  if (work.kind === "reconcile") {
    try {
      return await reconcile(work, io);
    } catch {
      return {
        kind: "unknown",
        reason: "Cannot verify the landed commits. Reconciling read-only.",
      };
    }
  }
  if (work.githubRequestId !== null)
    return { kind: "unknown", reason: "A provider receipt already exists." };
  const top = work.members.at(-1);
  const frozen = work.prepared;
  if (!top || (frozen === null && work.kind === "dispatch"))
    return { kind: "needs-action", reason: "Missing prepared dispatch intent" };
  let outcome: MergeOutcome;
  try {
    outcome = await verifyCandidate(work, io);
  } catch (error) {
    return preflightFailure(error);
  }
  if (work.kind === "prepare" || outcome.kind !== "ready") return outcome;
  if (
    frozen?.baseSha !== outcome.prepared.baseSha ||
    frozen.treeSha !== outcome.prepared.treeSha ||
    frozen.stackNumber !== outcome.prepared.stackNumber
  )
    return {
      kind: "needs-action",
      reason:
        "Prepared base, tree or native stack changed. Recheck before retrying.",
    };
  return submitNativeMerge(top, io.put, (sha) => reconcile(work, io, sha), {
    bypassRules: work.members.length === 1,
  });
}

const MergeCommitQuerySchema = z.object({
  repository: z.object({
    pullRequest: z
      .object({
        mergeCommit: z
          .object({ oid: z.string().regex(/^[a-f0-9]{40}$/u) })
          .nullable(),
      })
      .nullable(),
  }),
});

/** GitHub REST API 2026-03-10 omits merge_commit_sha on pull request payloads.
 * Read the merged commit OID via GraphQL when REST does not include it. */
export async function readMergeCommitSha(
  github: GitHubClient,
  pr: number,
): Promise<string | null> {
  const [owner, name] = github.repo.split("/");
  const data = await github.graphql(
    "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){mergeCommit{oid}}}}",
    { owner, name, number: pr },
    MergeCommitQuerySchema,
  );
  return data.repository.pullRequest?.mergeCommit?.oid ?? null;
}

/** Deliberately no user credential resolution, gh, gs, checkout, or custom API host. */
export function workerAdapter(
  work: MergeWork,
  environment: Readonly<Record<string, string | undefined>>,
): Adapter {
  const token = environment["MERGE_GH_TOKEN"];
  if (token?.startsWith("ghs_") !== true)
    throw new Error("Merge requires a GitHub App installation token");
  const woodpecker = environment["MERGE_WOODPECKER_TOKEN"]?.trim();
  if (
    (woodpecker === undefined || woodpecker === "") &&
    work.kind !== "reconcile"
  )
    throw new Error("Merge requires a Woodpecker token");
  const github = new GitHubClient(token);
  const observer = new CiObserver(github, {
    token: woodpecker ?? "",
    baseUrl: WOODPECKER_URL,
    repoId: 1,
  });
  const send = (
    path: string,
    operation: { method: "GET" } | { method: "PUT"; body: string },
  ) =>
    fetch(`https://api.github.com${path}`, {
      ...operation,
      headers: {
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2026-03-10",
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  return {
    producerLogin:
      MERGE_RELEASE.stage === "active" && work.producer !== undefined
        ? MERGE_RELEASE.producerLogins[work.producer]
        : undefined,
    main: () => readMainTip(github),
    snapshot: (pr) => observer.snapshot(pr, undefined, true, "main"),
    mergeCommit: (pr) => readMergeCommitSha(github, pr),
    read: async (path) => {
      const response = await send(path, { method: "GET" });
      if (!response.ok)
        throw new Error(`GitHub read failed (${String(response.status)})`);
      return response.json();
    },
    // Bind the capability once. GitHub requires Contents:write to read an
    // async receipt, but only a fresh dispatch can issue a PUT.
    put:
      work.kind === "dispatch" && work.githubRequestId === null
        ? (path, body) => send(path, { method: "PUT", body })
        : () => {
            throw new Error("Merge write requires a dispatch");
          },
  };
}

export async function executeMergeWorker(): Promise<MergeOutcome> {
  const work = MergeWorkSchema.parse(await Bun.stdin.json());
  if (work.kind === "dispatch" && MERGE_RELEASE.stage !== "active")
    return {
      kind: "needs-action",
      reason: "Merge App dispatch is not active",
    };
  const io = workerAdapter(work, Bun.env);
  return MergeOutcomeSchema.parse(await runMergeWork(work, io));
}
