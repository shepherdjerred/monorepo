import { isRenovatePullRequest } from "@shepherdjerred/ops-clients/renovate.ts";
import { z } from "zod";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import type { FetchLike } from "./delivery-sync-http.ts";

const GITHUB_GRAPHQL_URL = "https://api.github.com/graphql";

const OPEN_PR_CONTEXTS_QUERY = `
query OwnerWakeupOpenPrs($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef {
      target {
        oid
      }
    }
    pullRequests(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number
        title
        url
        isDraft
        updatedAt
        mergeable
        headRefName
        baseRefName
        author { __typename login }
        commits(last: 1) {
          nodes {
            commit {
              oid
              statusCheckRollup {
                contexts(first: 100) {
                  nodes {
                    __typename
                    ... on StatusContext {
                      context
                      state
                    }
                    ... on CheckRun {
                      name
                      status
                      conclusion
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

const ContextNodeSchema = z.union([
  z.object({
    __typename: z.literal("StatusContext"),
    context: z.string(),
    state: z.string(),
  }),
  z.object({
    __typename: z.literal("CheckRun"),
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullable(),
  }),
  z.object({ __typename: z.string() }),
]);

const OpenPrGraphqlResponseSchema = z.object({
  data: z.object({
    repository: z.object({
      defaultBranchRef: z
        .object({ target: z.object({ oid: z.string().min(7) }).nullable() })
        .nullable(),
      pullRequests: z.object({
        nodes: z.array(
          z.object({
            number: z.number().int().positive(),
            title: z.string(),
            url: z.string(),
            isDraft: z.boolean(),
            updatedAt: z.string(),
            mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
            headRefName: z.string(),
            baseRefName: z.string(),
            author: z
              .object({ __typename: z.string(), login: z.string() })
              .nullable(),
            commits: z.object({
              nodes: z.array(
                z.object({
                  commit: z.object({
                    oid: z.string().min(7),
                    statusCheckRollup: z
                      .object({
                        contexts: z.object({
                          nodes: z.array(ContextNodeSchema.nullable()),
                        }),
                      })
                      .nullable(),
                  }),
                }),
              ),
            }),
          }),
        ),
      }),
    }),
  }),
});

export type OpenPrWakeupCandidate = {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly isDraft: boolean;
  readonly updatedAt: string;
  readonly mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  readonly headRefName: string;
  readonly baseRefName: string;
  readonly authorLogin: string | null;
  readonly authorIsUser: boolean;
  readonly headSha: string;
  readonly codeReviewSuccess: boolean;
  readonly mergeConflictSuccess: boolean;
};

export type OpenPrWakeupSnapshot = {
  readonly mainSha: string;
  readonly pullRequests: readonly OpenPrWakeupCandidate[];
};

export function hasPassingPrChecks(pr: OpenPrWakeupCandidate): boolean {
  return (
    !pr.isDraft &&
    pr.mergeable === "MERGEABLE" &&
    pr.codeReviewSuccess &&
    pr.mergeConflictSuccess &&
    !isRenovatePullRequest({
      branch: pr.headRefName,
      authorLogin: pr.authorLogin ?? undefined,
    })
  );
}

function hasPassingCheck(
  nodes: readonly (z.infer<typeof ContextNodeSchema> | null)[],
  targetName: string,
): boolean {
  const lower = targetName.toLowerCase();
  return nodes.some((node) => {
    if (node === null) return false;
    if (node.__typename === "StatusContext" && "context" in node) {
      return (
        node.context.toLowerCase() === lower &&
        node.state.toUpperCase() === "SUCCESS"
      );
    }
    if (node.__typename === "CheckRun" && "name" in node) {
      return (
        node.name.toLowerCase() === lower &&
        node.status.toUpperCase() === "COMPLETED" &&
        node.conclusion?.toUpperCase() === "SUCCESS"
      );
    }
    return false;
  });
}

export async function fetchGitHubOpenPrWakeupSnapshot(params: {
  readonly owner: string;
  readonly repo: string;
  readonly fetch?: FetchLike | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<OpenPrWakeupSnapshot | null> {
  const { token } = await createGitHubAppInstallationToken();
  const doFetch =
    params.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const response = await doFetch(GITHUB_GRAPHQL_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      query: OPEN_PR_CONTEXTS_QUERY,
      variables: { owner: params.owner, name: params.repo },
    }),
    ...(params.signal === undefined ? {} : { signal: params.signal }),
  });
  if (!response.ok) {
    throw new Error(
      `GitHub GraphQL open PR query returned HTTP ${String(response.status)}`,
    );
  }
  return parseOpenPrSnapshot(await response.json());
}

function parseOpenPrSnapshot(input: unknown): OpenPrWakeupSnapshot | null {
  const parsed = OpenPrGraphqlResponseSchema.parse(input);
  const mainSha = parsed.data.repository.defaultBranchRef?.target?.oid ?? null;
  if (mainSha === null) return null;

  const pullRequests: OpenPrWakeupCandidate[] = [];
  for (const node of parsed.data.repository.pullRequests.nodes) {
    const commit = node.commits.nodes[0]?.commit;
    if (commit === undefined) continue;
    const contexts = commit.statusCheckRollup?.contexts.nodes ?? [];
    pullRequests.push({
      number: node.number,
      title: node.title,
      url: node.url,
      isDraft: node.isDraft,
      updatedAt: node.updatedAt,
      mergeable: node.mergeable,
      headRefName: node.headRefName,
      baseRefName: node.baseRefName,
      authorLogin: node.author?.login ?? null,
      authorIsUser: node.author?.__typename === "User",
      headSha: commit.oid,
      codeReviewSuccess: hasPassingCheck(contexts, "ci/code-review"),
      mergeConflictSuccess: hasPassingCheck(contexts, "ci/merge-conflict"),
    });
  }
  return { mainSha, pullRequests };
}

function nonEmptyEnv(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Reads optional Hub Merge and GitHub App bootstrap env for wakeup sync. */
export function resolveDeliverySyncWakeupBootstrap(
  env: Readonly<Record<string, string | undefined>>,
  signal: AbortSignal | undefined,
  repoDefaults?: { readonly owner: string; readonly repo: string },
): {
  readonly mergeHubApiUrl?: string | undefined;
  readonly mergeHubToken?: string | undefined;
  readonly fetchOpenPrSnapshot?:
    | (() => Promise<OpenPrWakeupSnapshot | null>)
    | undefined;
} {
  const owner = repoDefaults?.owner ?? "shepherdjerred";
  const repo = repoDefaults?.repo ?? "monorepo";
  const mergeHubApiUrl =
    nonEmptyEnv(env["OPS_DASHBOARD_URL"]) ?? nonEmptyEnv(env["OPS_HUB_URL"]);
  const mergeHubToken = nonEmptyEnv(env["OPS_INGEST_TOKEN"]);
  const hasGitHubApp =
    nonEmptyEnv(env["GITHUB_APP_ID"]) !== undefined &&
    nonEmptyEnv(env["GITHUB_APP_INSTALLATION_ID"]) !== undefined &&
    nonEmptyEnv(env["GITHUB_APP_PRIVATE_KEY"]) !== undefined;
  return {
    mergeHubApiUrl,
    mergeHubToken,
    ...(hasGitHubApp
      ? {
          fetchOpenPrSnapshot: () =>
            fetchGitHubOpenPrWakeupSnapshot({
              owner,
              repo,
              signal,
            }),
        }
      : {}),
  };
}
