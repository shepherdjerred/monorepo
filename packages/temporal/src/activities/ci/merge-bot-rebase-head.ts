import { MergeShaSchema } from "@shepherdjerred/ops-model/merge.ts";
import { MERGE_RELEASE } from "@shepherdjerred/ops-model/merge-release.ts";
import { z } from "zod";
import {
  githubHeaders,
  REPOSITORY,
  type GitHubIo,
} from "./merge-bot-rebase-policy.ts";

const HeadCommitSchema = z.object({
  author: z.object({ login: z.string().optional() }).nullable(),
  commit: z.object({
    verification: z.object({ verified: z.boolean() }).optional(),
  }),
  parents: z.array(z.object({ sha: MergeShaSchema })),
});
const CompareSchema = z.object({
  status: z.enum(["ahead", "behind", "diverged", "identical"]),
});

/** `unreadable` means GitHub gave no answer, so the caller must not decide. */
export type ChangedHead = "app-update" | "unexpected" | "unreadable";

async function readGitHub<T>(
  path: string,
  schema: z.ZodType<T>,
  io: GitHubIo,
): Promise<T | null> {
  const response = await io.request(
    `https://api.github.com/repos/${REPOSITORY}/${path}`,
    {
      method: "GET",
      headers: githubHeaders(io.token),
      redirect: "error",
      signal: io.signal,
    },
  );
  if (!response.ok) return null;
  const parsed = schema.safeParse(await response.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

/**
 * Accept a changed PR head only when it is the merge App's own GitHub-signed
 * merge of `main` into the head that was queued. Anything else may carry
 * commits nobody queued, so it must not re-enter the queue automatically.
 */
export async function classifyChangedHead(
  headSha: string,
  previousHeadSha: string,
  io: GitHubIo,
): Promise<ChangedHead> {
  const commit = await readGitHub(`commits/${headSha}`, HeadCommitSchema, io);
  if (commit === null) return "unreadable";
  const [first, second, ...others] = commit.parents;
  if (
    second === undefined ||
    MERGE_RELEASE.stage === "prepared" ||
    commit.author?.login !== MERGE_RELEASE.appLogin ||
    commit.commit.verification?.verified !== true ||
    first?.sha !== previousHeadSha ||
    others.length > 0
  ) {
    return "unexpected";
  }
  // Page 2 omits the changed files, which only page 1 carries.
  const compared = await readGitHub(
    `compare/${second.sha}...main?per_page=1&page=2`,
    CompareSchema,
    io,
  );
  if (compared === null) return "unreadable";
  return compared.status === "ahead" || compared.status === "identical"
    ? "app-update"
    : "unexpected";
}
