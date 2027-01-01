import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import {
  TRACKER_ISSUE_LIFECYCLE,
  TrackerLifecycleInputSchema,
  TrackerLifecycleSchema,
  type TrackerLifecycleReader,
} from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";
import {
  TRACKER_SUPPORT_CREATE_PROCEDURE,
  TRACKER_SUPPORT_SEARCH_PROCEDURE,
  TrackerIssueRefSchema,
  TrackerSearchResultSchema,
  type TrackerIssueClient,
} from "@shepherdjerred/ops-model/support/tracker-issues.ts";
import { getUntypedClient, TRPCClientError } from "@trpc/client";
import type { AnyTRPCRouter } from "@trpc/server";
import { z } from "zod";

const conflictCode = z.object({ code: z.literal("CONFLICT") });
const conflict = {
  ok: false,
  code: "CONFLICT",
  message: "Tracker already has work for this case with a different summary",
} as const;
const unavailable = {
  ok: false,
  code: "SERVICE_UNAVAILABLE",
  message: "Tracker issue service is unavailable",
} as const;

async function trackerRequest<T>(execute: () => Promise<T>) {
  try {
    return { ok: true, data: await execute() } as const;
  } catch (error) {
    return error instanceof TRPCClientError &&
      conflictCode.safeParse(error.data).success
      ? conflict
      : unavailable;
  }
}

function connectTracker(url: string, timeoutMs: number, token?: string) {
  return getUntypedClient(
    createConsoleClient<AnyTRPCRouter>({
      url,
      ...(token === undefined ? {} : { token }),
      timeoutMs,
      fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
    }),
  );
}

function trackerLifecycleReader(url: string): TrackerLifecycleReader {
  const client = connectTracker(url, 4000);
  return async (identifier) => {
    const input = TrackerLifecycleInputSchema.parse({ identifier });
    const result: unknown = await client.query(TRACKER_ISSUE_LIFECYCLE, input);
    return TrackerLifecycleSchema.parse(result);
  };
}

function trackerIssueClient(url: string, token: string): TrackerIssueClient {
  const client = connectTracker(url, 2200, token);
  return {
    search: (input) =>
      trackerRequest(async () =>
        TrackerSearchResultSchema.parse(
          await client.query(TRACKER_SUPPORT_SEARCH_PROCEDURE, input),
        ),
      ),
    create: (input) =>
      trackerRequest(async () =>
        TrackerIssueRefSchema.parse(
          await client.mutation(TRACKER_SUPPORT_CREATE_PROCEDURE, input),
        ),
      ),
  };
}

export function trackerClients(
  url: string | undefined,
  token: string | undefined,
) {
  if (url === undefined)
    return { trackerLifecycle: undefined, trackerIssues: undefined };
  return {
    trackerLifecycle: trackerLifecycleReader(url),
    trackerIssues:
      token === undefined ? undefined : trackerIssueClient(url, token),
  };
}
