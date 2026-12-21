import { submitProducer } from "@shepherdjerred/root-scripts/lib/merge-producer.ts";
import { z } from "zod/v4";
import { resolveGitHubAppSlug } from "#lib/github-app-token.ts";
import { runCommand } from "./data-dragon-shell.ts";
import { findDataDragonPr } from "#shared/data-dragon-util.ts";

const OPEN_PR_JSON_FIELDS =
  "title,url,baseRefName,headRefName,isCrossRepository,author";

export const OpenPrListItemSchema = z.object({
  title: z.string(),
  url: z.string(),
  baseRefName: z.string(),
  headRefName: z.string(),
  isCrossRepository: z.boolean(),
  author: z.object({ is_bot: z.boolean(), login: z.string() }),
});

const OpenPrListSchema = z.array(OpenPrListItemSchema);

export type OpenPrListItem = z.infer<typeof OpenPrListSchema>[number];

const PrRevisionStateSchema = z.object({
  baseRefOid: z.string().min(1),
  headRefOid: z.string().min(1),
  headRefName: z.string().min(1),
});
const GitRefSchema = z.object({ object: z.object({ sha: z.string().min(1) }) });

export type PrRevisionState = z.infer<typeof PrRevisionStateSchema> & {
  mainRefOid: string;
  mergeBaseRefOid: string;
};

export async function getPrRevisionState(input: {
  repoSlug: string;
  prUrl: string;
  token: string;
  run?: typeof runCommand;
}): Promise<PrRevisionState> {
  const run = input.run ?? runCommand;
  const prState = PrRevisionStateSchema.parse(
    JSON.parse(
      await run(
        [
          "gh",
          "pr",
          "view",
          input.prUrl,
          "--repo",
          input.repoSlug,
          "--json",
          "baseRefOid,headRefOid,headRefName",
        ],
        { cwd: "/tmp", env: { GH_TOKEN: input.token } },
      ),
    ),
  );
  const mainRef = GitRefSchema.parse(
    JSON.parse(
      await run(["gh", "api", `repos/${input.repoSlug}/git/ref/heads/main`], {
        cwd: "/tmp",
        env: { GH_TOKEN: input.token },
      }),
    ),
  );
  // baseRefOid is GitHub's CURRENT base branch tip, not the revision this
  // proposal was generated from. Compare immutable revisions to prove ancestry.
  const comparison = z
    .object({
      merge_base_commit: z.object({ sha: z.string().min(1) }),
    })
    .parse(
      JSON.parse(
        await run(
          [
            "gh",
            "api",
            `repos/${input.repoSlug}/compare/${mainRef.object.sha}...${prState.headRefOid}`,
          ],
          { cwd: "/tmp", env: { GH_TOKEN: input.token }, redactOutput: true },
        ),
      ),
    );
  return {
    ...prState,
    mainRefOid: mainRef.object.sha,
    mergeBaseRefOid: comparison.merge_base_commit.sha,
  };
}

export async function isPrBasedOnCurrentMain(input: {
  repoSlug: string;
  prUrl: string;
  token: string;
  run?: typeof runCommand;
}): Promise<boolean> {
  const state = await getPrRevisionState(input);
  return state.mergeBaseRefOid === state.mainRefOid;
}

export async function findOpenGeneratedPrUrl(input: {
  repoSlug: string;
  filterArgs: string[];
  token: string;
  matches: (pr: OpenPrListItem, appSlug: string) => boolean;
}): Promise<string | undefined> {
  const appSlug = await resolveGitHubAppSlug();
  const output = await runCommand(
    [
      "gh",
      "pr",
      "list",
      "--repo",
      input.repoSlug,
      "--state",
      "open",
      ...input.filterArgs,
      "--json",
      OPEN_PR_JSON_FIELDS,
    ],
    { cwd: "/tmp", env: { GH_TOKEN: input.token } },
  );
  const prs = OpenPrListSchema.parse(JSON.parse(output));
  return prs.find((pr) => input.matches(pr, appSlug))?.url;
}

/**
 * Lists open PRs matching `filterArgs` and returns the URL of the one
 * AUTHENTICATED as this updater's own PR for `version`, or `undefined`. The
 * match (see `findDataDragonPr`) requires the exact generated title, `main`
 * base, a same-repo head of the generated branch shape, and the author being
 * this GitHub App's bot — its slug is resolved live from the numeric
 * `GITHUB_APP_ID` (`resolveGitHubAppSlug`), not a hard-coded login. So a
 * same-title PR from a fork, another base, or a repository collaborator's
 * look-alike branch is never accepted.
 */
async function findAuthenticatedDataDragonPrUrl(
  repoSlug: string,
  filterArgs: string[],
  version: string,
  token: string,
): Promise<string | undefined> {
  return await findOpenGeneratedPrUrl({
    repoSlug,
    filterArgs,
    token,
    matches: (pr, appSlug) =>
      findDataDragonPr([pr], version, appSlug) !== undefined,
  });
}

/**
 * The URL of an already-open PR bumping to `latestVersion`, or `undefined` if
 * none is open. Prevents the duplicate-PR pattern behind #1827/#1856: a prior
 * run's PR stuck on CI (or unmerged for any reason) — or an activity retry that
 * follows an attempt which already ran `gh pr create` — would otherwise open a
 * second PR for the identical version bump. The broad server-side `--search`
 * term plus an exact client-side title comparison sidesteps GitHub search's
 * fuzzy tokenization of version strings containing dots.
 *
 * Returns the URL (not just a boolean) so the retry path can finish the
 * matched PR's auto-merge setup — an attempt that died between `gh pr create`
 * and `gh pr merge --auto` would otherwise leave the PR stuck with auto-merge
 * never enabled.
 *
 * A plain function (not a Temporal activity) so `updateDataDragon` can call it
 * INSIDE its own retried body — the only place the dedup check is retry-safe.
 */
export function findOpenDataDragonPrUrl(
  repoSlug: string,
  latestVersion: string,
  token: string,
): Promise<string | undefined> {
  return findAuthenticatedDataDragonPrUrl(
    repoSlug,
    ["--search", `${latestVersion} in:title`],
    latestVersion,
    token,
  );
}

export async function getOpenDataDragonPrState(input: {
  repoSlug: string;
  latestVersion: string;
  token: string;
}): Promise<
  | { prUrl: string; state: PrRevisionState }
  | { prUrl: undefined; state: undefined }
> {
  const prUrl = await findOpenDataDragonPrUrl(
    input.repoSlug,
    input.latestVersion,
    input.token,
  );
  if (prUrl === undefined) return { prUrl, state: undefined };
  return {
    prUrl,
    state: await getPrRevisionState({
      repoSlug: input.repoSlug,
      prUrl,
      token: input.token,
    }),
  };
}

/**
 * The URL of the authenticated bot PR open on the exact `branch` head, or
 * `undefined`. Unlike the title `--search` above, `--head` is a direct filter
 * with no search-index lag, so it reliably sees a PR opened moments ago — the
 * property the concurrent-create recovery in `createDataDragonPr` relies on.
 */
export function findOpenPrUrlForHead(
  repoSlug: string,
  branch: string,
  version: string,
  token: string,
): Promise<string | undefined> {
  return findAuthenticatedDataDragonPrUrl(
    repoSlug,
    ["--head", branch],
    version,
    token,
  );
}

export type CreateDataDragonPrArgs = {
  repoSlug: string;
  repoDir: string;
  branch: string;
  base: string;
  title: string;
  body: string;
  version: string;
  token: string;
};

export type CreateDataDragonPrDeps = {
  run?: typeof runCommand;
  findOnHead?: typeof findOpenPrUrlForHead;
};

export type CreateGeneratedPrArgs = {
  repoSlug: string;
  repoDir: string;
  branch: string;
  base: string;
  title: string;
  body: string;
  token: string;
};

export type CreateGeneratedPrDeps = {
  run?: typeof runCommand;
  findOnHead: () => Promise<string | undefined>;
};

export async function ensureGeneratedPrAutoMerge(input: {
  producer?:
    | "data-dragon"
    | "scout-lane-priors"
    | "scout-champion-meta"
    | "scout-tips";
  headSha?: string | undefined;
  repoSlug: string;
  prUrl: string;
  token: string;
  run?: typeof runCommand;
  onFailure?: (error: unknown) => void;
}): Promise<boolean> {
  try {
    if (
      input.repoSlug === "shepherdjerred/monorepo" &&
      (await submitProducer({
        producer: input.producer ?? "data-dragon",
        pr: input.prUrl,
        githubToken: input.token,
        headSha: input.headSha,
      }))
    )
      return true;
    await (input.run ?? runCommand)(
      [
        "gh",
        "pr",
        "merge",
        "--repo",
        input.repoSlug,
        "--auto",
        "--squash",
        input.prUrl,
      ],
      { cwd: "/tmp", env: { GH_TOKEN: input.token }, redactOutput: true },
    );
    return true;
  } catch (error: unknown) {
    input.onFailure?.(error);
    return false;
  }
}

export async function createGeneratedPr(
  args: CreateGeneratedPrArgs,
  deps: CreateGeneratedPrDeps,
): Promise<{ url: string; recovered: boolean }> {
  const run = deps.run ?? runCommand;
  try {
    const url = await run(
      [
        "gh",
        "pr",
        "create",
        "--repo",
        args.repoSlug,
        "--base",
        args.base,
        "--head",
        args.branch,
        "--title",
        args.title,
        "--body",
        args.body,
      ],
      { cwd: args.repoDir, env: { GH_TOKEN: args.token }, redactOutput: true },
    );
    return { url, recovered: false };
  } catch (error) {
    const existing = await deps.findOnHead();
    if (existing === undefined) {
      throw error;
    }
    return { url: existing, recovered: true };
  }
}

/**
 * Opens the Data Dragon PR for `branch`, idempotently across concurrent retry
 * attempts. The entry dedup check (`findOpenDataDragonPrUrl`) can't be atomic
 * across the minutes-long clone/install/update window, so two attempts can both
 * pass it and reach here. The deterministic per-version `branch` (see
 * `branchName`) makes GitHub itself the serialization point: it refuses a second
 * open PR for the same head→base, so at most one racing attempt's `gh pr create`
 * succeeds. The loser's create fails; if the authenticated bot PR now exists on
 * this exact head (`findOnHead`, a lag-free `--head` lookup, not the search
 * index), it raced a sibling attempt — return that PR as `recovered` and let the
 * caller finish auto-merge on it rather than erroring the run. Only a create
 * failure with NO bot PR on the head is a genuine failure and rethrows.
 */
export async function createDataDragonPr(
  args: CreateDataDragonPrArgs,
  deps: CreateDataDragonPrDeps = {},
): Promise<{ url: string; recovered: boolean }> {
  const generatedDeps: CreateGeneratedPrDeps = {
    findOnHead: async () =>
      await (deps.findOnHead ?? findOpenPrUrlForHead)(
        args.repoSlug,
        args.branch,
        args.version,
        args.token,
      ),
  };
  if (deps.run !== undefined) generatedDeps.run = deps.run;
  return await createGeneratedPr(args, generatedDeps);
}
