import {
  isExternalGitHubUser,
  scoutIssueNumber,
  scoutIssueUrl,
  SCOUT_SUPPORT_LABEL,
  SCOUT_SUPPORT_REPOSITORY,
} from "@shepherdjerred/ops-model/support/github.ts";
import type { DeliveryWork } from "@shepherdjerred/ops-model/support/contract.ts";
import { z } from "zod";
import type { FetchLike } from "#lib/github-app-token.ts";

export type CommentOutcome =
  | { state: "delivered"; externalReceipt: string }
  | { state: "failed" | "unknown" };

const repositoryApi = `https://api.github.com/repos/${SCOUT_SUPPORT_REPOSITORY}`;
const RepositorySchema = z.object({
  full_name: z.string(),
  private: z.literal(false),
  visibility: z.literal("public"),
});
const IssueSchema = z.object({
  number: z.number().int().positive(),
  user: z.object({
    id: z.number().int().positive(),
    login: z.string(),
    type: z.string(),
  }),
  author_association: z.string(),
  labels: z.array(z.object({ name: z.string() })),
  pull_request: z.unknown().optional(),
});
const CreatedCommentSchema = z.object({ id: z.number().int().positive() });

async function eligibleIssue(
  number: number,
  requesterId: string,
  request: (path: string, init: RequestInit) => Promise<Response>,
): Promise<boolean> {
  const repository = await request("", { method: "GET" });
  if (!repository.ok) return false;
  const repo = RepositorySchema.safeParse(await repository.json()).data;
  if (repo?.full_name.toLowerCase() !== SCOUT_SUPPORT_REPOSITORY) return false;
  const response = await request(`/issues/${String(number)}`, {
    method: "GET",
  });
  if (!response.ok) return false;
  const issue = IssueSchema.safeParse(await response.json()).data;
  return (
    issue?.number === number &&
    issue.pull_request === undefined &&
    requesterId === `github:user:${String(issue.user.id)}` &&
    isExternalGitHubUser(issue.user, issue.author_association) &&
    issue.labels.some(({ name }) => name === SCOUT_SUPPORT_LABEL)
  );
}

async function sendComment(
  issueNumber: number,
  body: string,
  request: (path: string, init: RequestInit) => Promise<Response>,
): Promise<CommentOutcome> {
  try {
    const response = await request(`/issues/${String(issueNumber)}/comments`, {
      method: "POST",
      body: JSON.stringify({ body }),
    });
    if (response.status === 201) {
      const created = CreatedCommentSchema.safeParse(
        await response.json(),
      ).data;
      if (created !== undefined) {
        return {
          state: "delivered",
          externalReceipt: `${scoutIssueUrl(issueNumber)}#issuecomment-${String(created.id)}`,
        };
      }
    }
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 408
    ) {
      return { state: "failed" };
    }
    return { state: "unknown" };
  } catch {
    // The request may have reached GitHub before its response was lost.
    return { state: "unknown" };
  }
}

/** Posts the approved body only after rechecking the exact current public issue. */
export async function postApprovedGitHubComment(input: {
  readonly work: DeliveryWork;
  readonly token: () => Promise<string>;
  readonly signal: AbortSignal;
  readonly fetch: FetchLike;
}): Promise<CommentOutcome> {
  const { work } = input;
  const issueNumber = scoutIssueNumber(work.conversationId);
  if (issueNumber === null) return { state: "failed" };

  try {
    const token = await input.token();
    const request = (path: string, init: RequestInit) =>
      input.fetch(repositoryApi + path, {
        ...init,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "error",
        signal: input.signal,
      });
    if (!(await eligibleIssue(issueNumber, work.requesterId, request))) {
      return { state: "failed" };
    }
    input.signal.throwIfAborted();
    return await sendComment(issueNumber, work.body, request);
  } catch {
    // Provider details may include private authentication material.
    return { state: "failed" };
  }
}
