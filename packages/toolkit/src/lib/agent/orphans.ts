import { z } from "zod";
import type { PrOrphan } from "@shepherdjerred/agent-identity/ownership-contract";
import { runGhCommand } from "#lib/github/client.ts";

export const MONOREPO_REPOSITORY = "shepherdjerred/monorepo";

export const OPEN_MONOREPO_PR_ARGS = [
  "pr",
  "list",
  "--state",
  "open",
  "--limit",
  "1000",
  "--json",
  "number,url",
] as const;

const OpenPullRequestSchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
});

const REF_PATTERN = /^shepherdjerred\/monorepo#(\d+)$/u;
const URL_PATTERN =
  /github\.com\/shepherdjerred\/monorepo\/pull\/(\d+)(?:[/?#]|$)/u;

export type OpenPullRequestLookup =
  | { readonly ok: true; readonly numbers: ReadonlySet<number> }
  | { readonly ok: false; readonly warning: string };

export type PullRequestListRunner = (
  args: readonly string[],
  repo: string,
) => Promise<{
  readonly success: boolean;
  readonly data?:
    | readonly { readonly number: number; readonly url: string }[]
    | undefined;
  readonly error?: string | undefined;
}>;

export function monorepoPullRequestNumber(
  refId: string,
  url: string | null,
): number | null {
  return (
    numberFrom(REF_PATTERN, refId) ??
    (url === null ? null : numberFrom(URL_PATTERN, url)) ??
    numberFrom(URL_PATTERN, refId)
  );
}

function numberFrom(pattern: RegExp, value: string): number | null {
  const match = pattern.exec(value);
  const digits = match?.[1];
  if (digits === undefined) return null;
  return Number(digits);
}

export function retainOpenMonorepoPullRequests(
  items: readonly PrOrphan[],
  openNumbers: ReadonlySet<number>,
): PrOrphan[] {
  return items.filter((item) => {
    const number = monorepoPullRequestNumber(item.refId, item.url);
    return number !== null && openNumbers.has(number);
  });
}

export function orphanPullRequestWarning(detail: string): string {
  return `gh pr list --state open failed for ${MONOREPO_REPOSITORY}: ${detail}. Showing registry candidates.`;
}

async function runOpenPullRequestList(
  args: readonly string[],
  repo: string,
): Promise<{
  readonly success: boolean;
  readonly data?:
    | readonly { readonly number: number; readonly url: string }[]
    | undefined;
  readonly error?: string | undefined;
}> {
  const result = await runGhCommand(
    [...args],
    z.array(OpenPullRequestSchema),
    repo,
  );
  return {
    success: result.success,
    ...(result.data === undefined ? {} : { data: result.data }),
    ...(result.error === undefined ? {} : { error: result.error }),
  };
}

export async function listOpenMonorepoPullRequests(
  run: PullRequestListRunner = runOpenPullRequestList,
): Promise<OpenPullRequestLookup> {
  try {
    const result = await run(OPEN_MONOREPO_PR_ARGS, MONOREPO_REPOSITORY);
    if (!result.success || result.data === undefined) {
      return {
        ok: false,
        warning: orphanPullRequestWarning(
          result.error ?? "gh returned no pull request list",
        ),
      };
    }
    return {
      ok: true,
      numbers: new Set(result.data.map((pullRequest) => pullRequest.number)),
    };
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, warning: orphanPullRequestWarning(detail) };
  }
}
