import type { FetchLike } from "#src/http.ts";
import { z } from "zod";

const CompareSchema = z.object({
  status: z.string(),
  merge_base_commit: z.object({ sha: z.string() }),
  files: z.array(
    z.object({
      filename: z.string(),
      previous_filename: z.string().optional(),
    }),
  ),
});

/**
 * Woodpecker stops waiting for `/ciconfig` after about 10 seconds, and a main
 * push needs other lookups in that time. A slower comparison selects the full
 * graph instead of leaving main without a pipeline.
 */
const MAIN_COMPARE_TIMEOUT_MS = 5000;

/**
 * Woodpecker's push payload contains only this push's files. Compare from the
 * last wholly successful main pipeline so changes from a failed release stay
 * selected on a later push. Any uncertain comparison selects the full graph.
 */
export async function changedFilesSince(
  repository: string,
  base: string,
  head: string,
  fetchImpl: FetchLike,
): Promise<string[] | undefined> {
  if (!/^[a-f0-9]{40}$/u.test(base) || !/^[a-f0-9]{40}$/u.test(head)) {
    return undefined;
  }
  const url = new URL(
    `https://api.github.com/repos/${repository}/compare/${base}...${head}`,
  );
  try {
    const response = await fetchImpl(url, {
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      },
    });
    if (!response.ok) return undefined;
    const compared = CompareSchema.safeParse(await response.json());
    if (!compared.success) return undefined;
    return compared.data.merge_base_commit.sha !== base ||
      !["ahead", "identical"].includes(compared.data.status) ||
      compared.data.files.length >= 300
      ? undefined
      : compared.data.files.flatMap((file) =>
          file.previous_filename === undefined
            ? [file.filename]
            : [file.filename, file.previous_filename],
        );
  } catch {
    return undefined;
  }
}

export type CompareChangedFiles = (
  repository: string,
  base: string,
  head: string,
) => Promise<string[] | undefined>;

/**
 * The comparison for main pushes. It signs in because GitHub limits, and at
 * times fails, anonymous requests that it still answers with a token.
 */
export function createMainCompare(
  token: string,
  request: FetchLike = fetch,
  timeoutMs = MAIN_COMPARE_TIMEOUT_MS,
): CompareChangedFiles {
  return (repository, base, head) =>
    changedFilesSince(repository, base, head, (url) =>
      request(url, {
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2026-03-10",
        },
      }),
    );
}
