import { z } from "zod";
import type { FetchLike } from "#src/http.ts";

const SHA_RE = /^[a-f0-9]{40}$/u;
const COMPARE_FILE_LIMIT = 300;
const PULL_FILES_PER_PAGE = 100;
const PULL_FILES_MAX_PAGES = 30;
const PULL_FILES_CONCURRENCY = 10;
const DEFAULT_PATH_BUDGET_MS = 8000;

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

type FileEntry = z.infer<typeof FileEntrySchema>;

function collectFilePaths(files: readonly FileEntry[], out: Set<string>): void {
  for (const file of files) {
    out.add(file.filename);
    if (file.previous_filename !== undefined) {
      out.add(file.previous_filename);
    }
  }
}

function parseLastPage(linkHeader: string | null): number | undefined {
  if (linkHeader === null) return undefined;
  for (const part of linkHeader.split(",")) {
    if (!part.includes('rel="last"')) continue;
    const start = part.indexOf("<");
    const end = part.indexOf(">", start + 1);
    if (start === -1 || end <= start + 1) continue;
    try {
      const raw = new URL(part.slice(start + 1, end)).searchParams.get("page");
      if (raw === null || !/^\d+$/u.test(raw)) continue;
      const parsed = Number.parseInt(raw, 10);
      return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
    } catch {
      continue;
    }
  }
  return undefined;
}

async function fetchPullFilesPage(
  repository: string,
  prNumber: number,
  page: number,
  authenticated: FetchLike,
): Promise<
  | { readonly files: FileEntry[]; readonly lastPage: number | undefined }
  | undefined
> {
  const url = new URL(
    `https://api.github.com/repos/${repository}/pulls/${String(prNumber)}/files?per_page=${String(PULL_FILES_PER_PAGE)}&page=${String(page)}`,
  );
  const response = await authenticated(url);
  if (!response.ok) return undefined;
  const parsed = PullFilesSchema.safeParse(await response.json());
  if (!parsed.success) return undefined;
  return {
    files: parsed.data,
    lastPage: parseLastPage(response.headers.get("link")),
  };
}

async function fetchPagesInParallel(input: {
  readonly repository: string;
  readonly prNumber: number;
  readonly endPage: number;
  readonly authenticated: FetchLike;
  readonly paths: Set<string>;
}): Promise<boolean> {
  const { repository, prNumber, endPage, authenticated, paths } = input;
  for (let start = 2; start <= endPage; start += PULL_FILES_CONCURRENCY) {
    const batchEnd = Math.min(endPage, start + PULL_FILES_CONCURRENCY - 1);
    const pages = Array.from(
      { length: batchEnd - start + 1 },
      (_, index) => start + index,
    );
    const results = await Promise.all(
      pages.map((page) =>
        fetchPullFilesPage(repository, prNumber, page, authenticated),
      ),
    );
    for (const result of results) {
      if (result === undefined) return false;
      collectFilePaths(result.files, paths);
    }
  }
  return true;
}

async function fetchMemberPullPaths(
  repository: string,
  prNumber: number,
  authenticated: FetchLike,
): Promise<string[] | undefined> {
  const first = await fetchPullFilesPage(
    repository,
    prNumber,
    1,
    authenticated,
  );
  if (first === undefined) return undefined;
  const paths = new Set<string>();
  collectFilePaths(first.files, paths);
  if (first.files.length < PULL_FILES_PER_PAGE) return [...paths];

  if (first.lastPage !== undefined) {
    if (first.lastPage > PULL_FILES_MAX_PAGES) return undefined;
    const ok = await fetchPagesInParallel({
      repository,
      prNumber,
      endPage: first.lastPage,
      authenticated,
      paths,
    });
    return ok ? [...paths] : undefined;
  }

  for (let page = 2; page <= PULL_FILES_MAX_PAGES; page += 1) {
    const next = await fetchPullFilesPage(
      repository,
      prNumber,
      page,
      authenticated,
    );
    if (next === undefined) return undefined;
    collectFilePaths(next.files, paths);
    if (next.files.length < PULL_FILES_PER_PAGE) return [...paths];
  }
  // Hit GitHub's 3,000-file pull-request cap; fail closed to unknown diff.
  return undefined;
}

async function resolveMergeTrainPathsUnbounded(input: {
  readonly repository: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly members: readonly { readonly pr: number }[];
  readonly authenticated: FetchLike;
}): Promise<string[] | undefined> {
  const { repository, baseSha, headSha, members, authenticated } = input;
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
}

/**
 * Resolves the cumulative changed files for a verified single-parent merge-train
 * commit. Uses GitHub's `/compare` fast path when under the 300-file truncation
 * threshold; when a multi-PR train hits 300+ files, unions paginated
 * `/pulls/{pr}/files` across all verified member PRs (fetching pages 2..last in
 * parallel batches when the `Link` header reports `rel="last"`) within a
 * bounded wall-clock budget so `/ciconfig` never exceeds Woodpecker's client
 * timeout.
 */
export async function resolveMergeTrainPaths(input: {
  readonly repository: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly members: readonly { readonly pr: number }[];
  readonly authenticated: FetchLike;
  readonly budgetMs?: number;
}): Promise<string[] | undefined> {
  const {
    baseSha,
    headSha,
    members,
    budgetMs = DEFAULT_PATH_BUDGET_MS,
  } = input;
  if (!SHA_RE.test(baseSha) || !SHA_RE.test(headSha) || members.length === 0) {
    return undefined;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      resolveMergeTrainPathsUnbounded(input),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          resolve(undefined);
        }, budgetMs);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
