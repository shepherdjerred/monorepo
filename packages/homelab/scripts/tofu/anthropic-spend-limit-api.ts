/**
 * Read-only Anthropic Admin API client for the spend-limit probe: lists
 * workspaces and spend limits with bounded paging. Raw provider bodies never
 * appear in errors.
 */

import { z } from "zod";
import type { FetchLike } from "./anthropic-federation-auth.ts";

const WORKSPACES_ENDPOINT =
  "https://api.anthropic.com/v1/organizations/workspaces";
const SPEND_LIMITS_ENDPOINT =
  "https://api.anthropic.com/v1/organizations/spend_limits";
const ANTHROPIC_API_VERSION = "2023-06-01";
const SPEND_LIMITS_BETA_HEADER = "spend-limit-reads-2026-09-26";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;

const WorkspacesPageSchema = z
  .object({
    data: z.array(
      z.object({ id: z.string().min(1), name: z.string().min(1) }).loose(),
    ),
    has_more: z.boolean().optional(),
    last_id: z.string().nullable().optional(),
  })
  .loose();

const SpendLimitItemSchema = z
  .object({
    amount: z.union([z.string(), z.number()]).transform(String),
    period: z.string(),
    scope: z
      .object({
        type: z.string(),
        workspace_id: z.string().nullable().optional(),
      })
      .loose(),
  })
  .loose();

const SpendLimitsPageSchema = z
  .object({
    data: z.array(SpendLimitItemSchema),
    has_more: z.boolean().optional(),
    next_page: z.string().nullable().optional(),
    last_id: z.string().nullable().optional(),
  })
  .loose();

export type LiveSpendLimit = z.infer<typeof SpendLimitItemSchema>;
export type SpendLimitsProbeResult =
  | { readonly available: false; readonly status: number }
  | {
      readonly available: true;
      readonly status: number;
      readonly limits: readonly LiveSpendLimit[];
    };

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  fetcher: FetchLike,
  label: string,
): Promise<{ readonly status: number; readonly body: unknown }> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET",
      redirect: "error",
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error(
      `Anthropic ${label} request failed; provider output withheld`,
    );
  }

  if (response.status === 403 || response.status === 404) {
    return { status: response.status, body: null };
  }
  if (!response.ok) {
    throw new Error(
      `Anthropic ${label} request failed (HTTP ${String(response.status)}); provider output withheld`,
    );
  }

  try {
    return { status: response.status, body: await response.json() };
  } catch {
    throw new Error(
      `Anthropic ${label} returned invalid JSON; provider output withheld`,
    );
  }
}

export async function listWorkspaces(
  adminApiKey: string,
  fetcher: FetchLike,
): Promise<Map<string, string>> {
  const byName = new Map<string, string>();
  let afterId: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url =
      afterId === undefined
        ? `${WORKSPACES_ENDPOINT}?limit=100`
        : `${WORKSPACES_ENDPOINT}?limit=100&after_id=${encodeURIComponent(afterId)}`;
    const result = await fetchJson(
      url,
      { "x-api-key": adminApiKey, "anthropic-version": ANTHROPIC_API_VERSION },
      fetcher,
      "workspaces",
    );
    if (result.status !== 200) {
      throw new Error(
        `Anthropic workspaces request failed (HTTP ${String(result.status)}); provider output withheld`,
      );
    }
    const parsed = WorkspacesPageSchema.safeParse(result.body);
    if (!parsed.success) {
      throw new Error(
        "Anthropic workspaces returned an unexpected body; provider output withheld",
      );
    }
    for (const workspace of parsed.data.data) {
      byName.set(workspace.name, workspace.id);
    }
    const nextId = parsed.data.last_id;
    if (
      nextId === undefined ||
      nextId === null ||
      nextId === "" ||
      parsed.data.has_more !== true
    ) {
      break;
    }
    afterId = nextId;
  }
  return byName;
}

export async function listSpendLimits(
  adminApiKey: string,
  fetcher: FetchLike,
): Promise<SpendLimitsProbeResult> {
  const limits: LiveSpendLimit[] = [];
  let cursor: string | undefined;
  let lastStatus = 200;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url =
      cursor === undefined
        ? `${SPEND_LIMITS_ENDPOINT}?limit=100`
        : `${SPEND_LIMITS_ENDPOINT}?limit=100&page=${encodeURIComponent(cursor)}`;
    const result = await fetchJson(
      url,
      {
        "x-api-key": adminApiKey,
        "anthropic-version": ANTHROPIC_API_VERSION,
        "anthropic-beta": SPEND_LIMITS_BETA_HEADER,
      },
      fetcher,
      "spend-limits",
    );
    lastStatus = result.status;
    if (result.status === 403 || result.status === 404) {
      return { available: false, status: result.status };
    }
    const parsed = SpendLimitsPageSchema.safeParse(result.body);
    if (!parsed.success) {
      throw new Error(
        "Anthropic spend-limits returned an unexpected body; provider output withheld",
      );
    }
    limits.push(...parsed.data.data);
    const nextCursor = parsed.data.next_page ?? parsed.data.last_id;
    if (
      nextCursor === undefined ||
      nextCursor === null ||
      nextCursor === "" ||
      parsed.data.has_more !== true
    ) {
      break;
    }
    cursor = nextCursor;
  }
  return { available: true, status: lastStatus, limits };
}
