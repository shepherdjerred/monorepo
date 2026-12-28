import { z } from "zod";
import type { FetchLike } from "#src/http.ts";
import type { WoodpeckerApiOptions } from "#src/woodpecker-api.ts";

export const WorkflowStateSchema = z.looseObject({
  name: z.string(),
  state: z.string(),
  started: z.number().int().nonnegative().nullish(),
});

export const ActiveMainSummarySchema = z.looseObject({
  number: z.number().int().positive(),
  commit: z.string(),
  ref: z.string(),
  branch: z.string(),
  event: z.string(),
  status: z.string(),
  created: z.number().int().nonnegative().nullish(),
});

export const ActiveMainDetailSchema = ActiveMainSummarySchema.extend({
  workflows: z
    .array(WorkflowStateSchema)
    .nullish()
    .transform((value) => value ?? []),
});

const GitHubCompareStatusSchema = z.looseObject({
  status: z.string(),
});

const GitHubRefSchema = z.looseObject({
  object: z.looseObject({
    sha: z.string(),
  }),
});

export type ActiveMainSummary = z.infer<typeof ActiveMainSummarySchema>;
export type ActiveMainDetail = z.infer<typeof ActiveMainDetailSchema>;

export function createWoodpeckerClient(options: WoodpeckerApiOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const request = async (path: string, method = "GET") => {
    const response = await fetchImpl(new URL(path, options.baseUrl), {
      method,
      headers: { authorization: `Bearer ${options.token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new Error(
        `Main supersession API returned ${response.status.toString()}`,
      );
    }
    return response;
  };
  return {
    request,
    json: async (path: string): Promise<unknown> => {
      const response = await request(path);
      return response.json();
    },
  };
}

function isOlderMainPush(
  entry: ActiveMainSummary,
  currentNumber: number,
  defaultBranch: string,
): boolean {
  return (
    entry.number < currentNumber &&
    entry.event === "push" &&
    entry.branch === defaultBranch &&
    entry.ref === `refs/heads/${defaultBranch}` &&
    ["pending", "running"].includes(entry.status)
  );
}

async function collectCandidatesForStatus(input: {
  api: ReturnType<typeof createWoodpeckerClient>;
  prefix: string;
  status: string;
  currentNumber: number;
  defaultBranch: string;
  candidates: Map<number, ActiveMainSummary>;
}): Promise<void> {
  const { api, prefix, status, currentNumber, defaultBranch, candidates } =
    input;
  for (let page = 1; page <= 5; page++) {
    const query = new URLSearchParams({
      event: "push",
      branch: defaultBranch,
      status,
      perPage: "50",
      page: page.toString(),
    });
    const listed = z
      .array(ActiveMainSummarySchema)
      .parse(await api.json(`${prefix}?${query.toString()}`));
    for (const entry of listed) {
      if (isOlderMainPush(entry, currentNumber, defaultBranch)) {
        candidates.set(entry.number, entry);
      }
    }
    if (listed.length < 50) return;
  }
  throw new Error(
    "Main supersession exceeded its bounded active-pipeline scan",
  );
}

export async function listActiveCandidates(
  api: ReturnType<typeof createWoodpeckerClient>,
  prefix: string,
  currentNumber: number,
  defaultBranch: string,
): Promise<ActiveMainSummary[]> {
  const candidates = new Map<number, ActiveMainSummary>();
  // Scan in lifecycle order so a push that starts between reads is still
  // visible. The map deduplicates a push that appears in both.
  for (const status of ["pending", "running"]) {
    await collectCandidatesForStatus({
      api,
      prefix,
      status,
      currentNumber,
      defaultBranch,
      candidates,
    });
  }
  return [...candidates.values()].toSorted((a, b) => a.number - b.number);
}

export async function loadActiveDetails(
  api: ReturnType<typeof createWoodpeckerClient>,
  prefix: string,
  summaries: readonly ActiveMainSummary[],
): Promise<ActiveMainDetail[]> {
  const details: ActiveMainDetail[] = [];
  for (const summary of summaries) {
    const detail = ActiveMainDetailSchema.parse(
      await api.json(`${prefix}/${summary.number.toString()}`),
    );
    if (["pending", "running"].includes(detail.status)) {
      details.push(detail);
    }
  }
  return details;
}

export async function hasUnseenRecentMainPush(input: {
  api: ReturnType<typeof createWoodpeckerClient>;
  prefix: string;
  seen: ReadonlySet<number>;
  currentNumber: number;
  currentCreated: number | null | undefined;
  defaultBranch: string;
  maxAgeSeconds: number;
}): Promise<boolean> {
  const {
    api,
    prefix,
    currentNumber,
    currentCreated,
    defaultBranch,
    maxAgeSeconds,
  } = input;
  if (currentCreated === undefined || currentCreated === null) return false;
  // A compiling push can start after both active scans. Read the most recent
  // pushes across states once. This list only triggers the normal recheck.
  const query = new URLSearchParams({
    event: "push",
    branch: defaultBranch,
    perPage: "25",
    page: "1",
  });
  try {
    const listed = z
      .array(ActiveMainSummarySchema)
      .parse(await api.json(`${prefix}?${query.toString()}`));
    return listed.some(
      (entry) =>
        entry.number < currentNumber &&
        entry.event === "push" &&
        entry.branch === defaultBranch &&
        entry.ref === `refs/heads/${defaultBranch}` &&
        !input.seen.has(entry.number) &&
        ["created", "pending", "running"].includes(entry.status) &&
        entry.created !== undefined &&
        entry.created !== null &&
        currentCreated >= entry.created &&
        currentCreated - entry.created <= maxAgeSeconds,
    );
  } catch {
    return false;
  }
}

export async function readBranchTip(
  github: {
    readonly repo: string;
    readonly token: string;
    readonly fetchImpl?: FetchLike;
  },
  branch: string,
): Promise<string | null> {
  const fetchImpl = github.fetchImpl ?? fetch;
  const url = new URL(
    `https://api.github.com/repos/${github.repo}/git/ref/heads/${encodeURIComponent(branch)}`,
  );
  try {
    const response = await fetchImpl(url, {
      headers: {
        authorization: `Bearer ${github.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const parsed = GitHubRefSchema.safeParse(await response.json());
    if (!parsed.success || !/^[a-f0-9]{40}$/u.test(parsed.data.object.sha)) {
      return null;
    }
    return parsed.data.object.sha;
  } catch {
    return null;
  }
}

export async function isMainPushSuperseded(
  github: {
    readonly repo: string;
    readonly token: string;
    readonly fetchImpl?: FetchLike;
  },
  pipeline: {
    readonly event: string;
    readonly branch: string;
    readonly ref: string;
    readonly commit: string;
  },
  defaultBranch: string,
): Promise<string | null> {
  if (
    pipeline.event !== "push" ||
    pipeline.branch !== defaultBranch ||
    pipeline.ref !== `refs/heads/${defaultBranch}`
  ) {
    return null;
  }
  const tip = await readBranchTip(github, defaultBranch);
  if (tip === null || tip === pipeline.commit) return null;
  return (await isCurrentStrictlyAhead(github, pipeline.commit, tip))
    ? tip
    : null;
}

export async function isCurrentStrictlyAhead(
  github: {
    readonly repo: string;
    readonly token: string;
    readonly fetchImpl?: FetchLike;
  },
  baseCommit: string,
  headCommit: string,
): Promise<boolean> {
  if (
    baseCommit === headCommit ||
    !/^[a-f0-9]{40}$/u.test(baseCommit) ||
    !/^[a-f0-9]{40}$/u.test(headCommit)
  ) {
    return false;
  }
  const fetchImpl = github.fetchImpl ?? fetch;
  const url = new URL(
    `https://api.github.com/repos/${github.repo}/compare/${baseCommit}...${headCommit}`,
  );
  try {
    const response = await fetchImpl(url, {
      headers: {
        authorization: `Bearer ${github.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const parsed = GitHubCompareStatusSchema.safeParse(await response.json());
    return parsed.success && parsed.data.status === "ahead";
  } catch {
    return false;
  }
}
