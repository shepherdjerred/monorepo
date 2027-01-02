/**
 * Low-level GitHub HTTP + JSON-narrowing helpers shared by `./github.ts`.
 * Kept separate so the domain fetches stay focused. Untyped JSON is narrowed
 * with these accessors (never cast) per the repo's no-type-assertions rule.
 */

import { z } from "zod";
import {
  githubGet,
  githubHeaders,
  graphqlRateLimitError,
  parseLinkNext as parseRequestLinkNext,
  restCache,
  throwIfRateLimited,
} from "./github-request.ts";

/** Extract the `rel="next"` URL from a GitHub `Link` header, if present. */
export function parseLinkNext(header: string | null): string | null {
  return parseRequestLinkNext(header);
}

export const GITHUB_API_URL = "https://api.github.com";

export const CheckConclusionSchema = z.enum([
  "success",
  "failure",
  "neutral",
  "cancelled",
  "skipped",
  "timed_out",
  "action_required",
  "startup_failure",
  "stale",
]);
export type CheckConclusion = z.infer<typeof CheckConclusionSchema> | null;

const RecordSchema = z.record(z.string(), z.unknown());

export function asRecord(value: unknown): Record<string, unknown> | null {
  const result = RecordSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function recordField(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  return asRecord(record[key]);
}

/**
 * A REQUIRED array field from a GitHub response. Throws when the value is
 * missing or not an array rather than treating an unexpected shape as an empty
 * list: for the review gate, silently coercing a malformed `reviewThreads.nodes`
 * / `comments.nodes` / `check_runs` to `[]` would let a completed review pass
 * with its (possibly blocking) findings omitted. A genuinely empty connection
 * is still a valid `[]` and passes through.
 */
export function arrayField(
  record: Record<string, unknown>,
  key: string,
): unknown[] {
  const value = record[key];
  if (!Array.isArray(value)) {
    throw new TypeError(
      `Expected GitHub response field "${key}" to be an array, got ${value === null ? "null" : typeof value}`,
    );
  }
  return value;
}

export function stringField(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

export function numberField(
  record: Record<string, unknown>,
  key: string,
): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function boolField(
  record: Record<string, unknown>,
  key: string,
): boolean {
  return record[key] === true;
}

export function conclusionField(value: string | null): CheckConclusion {
  const result = CheckConclusionSchema.safeParse(value);
  return result.success ? result.data : null;
}

export async function getJsonWithLink(
  url: string,
  token: string,
): Promise<{ payload: unknown; linkNext: string | null }> {
  const response = await githubGet(url, { token, cache: restCache });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `GitHub API request failed with ${String(response.status)} ${response.statusText}: ${body}`,
    );
  }
  const payload: unknown = await response.json();
  return { payload, linkNext: parseLinkNext(response.headers.get("link")) };
}

export async function graphqlRequest(
  query: string,
  variables: Record<string, unknown>,
  token: string,
): Promise<unknown> {
  const response = await fetch(`${GITHUB_API_URL}/graphql`, {
    method: "POST",
    headers: { ...githubHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const body = await response.text();
    throwIfRateLimited(response, body, "/graphql");
    throw new Error(
      `GitHub GraphQL request failed with ${String(response.status)} ${response.statusText}: ${body}`,
    );
  }
  const payload: unknown = await response.json();
  const errors = asRecord(payload)?.["errors"];
  if (errors !== undefined) {
    const limited = graphqlRateLimitError(response, errors, "/graphql");
    if (limited !== null) throw limited;
    throw new Error(
      `GitHub GraphQL returned errors: ${JSON.stringify(errors)}`,
    );
  }
  return payload;
}

/**
 * POST a JSON body to a REST endpoint and return the parsed response.
 *
 * The gate runs in a light CI pod with a token and no `gh` CLI, so the one
 * write it performs — asking the provider to review the head — goes through the
 * same fetch path as every read.
 */
export async function postJson(
  url: string,
  body: unknown,
  token: string,
): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { ...githubHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const text = await response.text();
    throwIfRateLimited(response, text, new URL(url).pathname);
    throw new Error(
      `GitHub API request failed with ${String(response.status)} ${response.statusText}: ${text}`,
    );
  }
  return response.json();
}

/**
 * Yield each issue comment on a pull request as a record, across all pages.
 *
 * Non-record items are skipped; a non-array payload yields nothing. That
 * tolerance suits presence scans (skip/blocked signals), where "no match"
 * is an ordinary answer — callers that must distinguish "no comments" from a
 * contract regression paginate and validate themselves instead.
 */
export async function* eachIssueComment(input: {
  repo: string;
  number: number;
  token: string;
}): AsyncGenerator<Record<string, unknown>, void, void> {
  let url: string | null =
    `${GITHUB_API_URL}/repos/${input.repo}/issues/${String(input.number)}/comments?per_page=100`;
  while (url !== null) {
    const { payload, linkNext } = await getJsonWithLink(url, input.token);
    const comments = Array.isArray(payload) ? payload : [];
    for (const rawItem of comments) {
      const item = asRecord(rawItem);
      if (item !== null) yield item;
    }
    url = linkNext;
  }
}

export async function fetchPaginatedRecords(
  initialUrl: string,
  token: string,
): Promise<Record<string, unknown>[]> {
  let url: string | null = initialUrl;
  const records: Record<string, unknown>[] = [];
  while (url !== null) {
    const { payload, linkNext } = await getJsonWithLink(url, token);
    if (Array.isArray(payload)) {
      for (const rawItem of payload) {
        const item = asRecord(rawItem);
        if (item !== null) records.push(item);
      }
    }
    url = linkNext;
  }
  return records;
}

export function pickLatestByTimestamp<T>(
  items: readonly T[],
  getTimestamp: (item: T) => string | null,
): T | null {
  let chosen: T | null = null;
  let chosenScore = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    const parsed = Date.parse(getTimestamp(item) ?? "");
    const score = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    if (chosen === null || score >= chosenScore) {
      chosen = item;
      chosenScore = score;
    }
  }
  return chosen;
}

export function splitRepo(repo: string): { owner: string; name: string } {
  const [owner, name] = repo.split("/");
  if (
    owner === undefined ||
    name === undefined ||
    owner === "" ||
    name === ""
  ) {
    throw new Error(`Expected repository in owner/name form, got ${repo}`);
  }
  return { owner, name };
}
