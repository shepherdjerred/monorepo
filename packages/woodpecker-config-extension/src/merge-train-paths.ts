import { z } from "zod";
import type { FetchLike } from "#src/http.ts";

const SHA_RE = /^[a-f0-9]{40}$/u;
const COMPARE_FILE_LIMIT = 300;
const PULL_FILES_PER_PAGE = 100;
const PULL_FILES_MAX_PAGES = 30;

const FileEntrySchema = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
});

const CompareSchema = z.object({
  status: z.string(),
  merge_base_commit: z.object({ sha: z.string() }),
  files: z.array(FileEntrySchema),
});

const PullFilesSchema = z.array(FileEntrySchema);

function collectFilePaths(
  files: readonly z.infer<typeof FileEntrySchema>[],
  out: Set<string>,
): void {
  for (const file of files) {
    out.add(file.filename);
    if (file.previous_filename !== undefined) {
      out.add(file.previous_filename);
    }
  }
}

async function fetchMemberPullPaths(
  repository: string,
  prNumber: number,
  authenticated: FetchLike,
): Promise<string[] | undefined> {
  const paths = new Set<string>();
  for (let page = 1; page <= PULL_FILES_MAX_PAGES; page += 1) {
    const url = new URL(
      `https://api.github.com/repos/${repository}/pulls/${String(prNumber)}/files?per_page=${String(PULL_FILES_PER_PAGE)}&page=${String(page)}`,
    );
    const response = await authenticated(url);
    if (!response.ok) return undefined;
    const parsed = PullFilesSchema.safeParse(await response.json());
    if (!parsed.success) return undefined;
    collectFilePaths(parsed.data, paths);
    if (parsed.data.length < PULL_FILES_PER_PAGE) {
      return [...paths];
    }
  }
  // Hit GitHub's 3,000-file pull-request cap; fail closed to unknown diff.
  return undefined;
}

/**
 * Resolves the cumulative changed files for a verified single-parent merge-train
 * commit. Uses GitHub's `/compare` fast path when under the 300-file truncation
 * threshold; when a multi-PR train hits 300+ files, unions paginated
 * `/pulls/{pr}/files` across all verified member PRs instead of falsely
 * falling back to an unknown diff (which triggers un-partitioned playwright-e2e).
 */
export async function resolveMergeTrainPaths(input: {
  readonly repository: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly members: readonly { readonly pr: number }[];
  readonly authenticated: FetchLike;
}): Promise<string[] | undefined> {
  const { repository, baseSha, headSha, members, authenticated } = input;
  if (!SHA_RE.test(baseSha) || !SHA_RE.test(headSha) || members.length === 0) {
    return undefined;
  }
  try {
    const compareUrl = new URL(
      `https://api.github.com/repos/${repository}/compare/${baseSha}...${headSha}`,
    );
    const response = await authenticated(compareUrl);
    if (!response.ok) return undefined;
    const compared = CompareSchema.safeParse(await response.json());
    if (!compared.success) return undefined;
    if (
      compared.data.merge_base_commit.sha !== baseSha ||
      !["ahead", "identical"].includes(compared.data.status)
    ) {
      return undefined;
    }
    if (compared.data.files.length < COMPARE_FILE_LIMIT) {
      const paths = new Set<string>();
      collectFilePaths(compared.data.files, paths);
      return [...paths];
    }

    const memberPathLists = await Promise.all(
      members.map((member) =>
        fetchMemberPullPaths(repository, member.pr, authenticated),
      ),
    );
    const union = new Set<string>();
    for (const list of memberPathLists) {
      if (list === undefined) return undefined;
      for (const path of list) union.add(path);
    }
    return [...union];
  } catch {
    return undefined;
  }
}
