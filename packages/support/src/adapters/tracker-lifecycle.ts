import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import {
  TRACKER_ISSUE_LIFECYCLE,
  TrackerLifecycleInputSchema,
  TrackerLifecycleSchema,
  type TrackerLifecycleReader,
} from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";
import { getUntypedClient } from "@trpc/client";
import type { AnyTRPCRouter } from "@trpc/server";

export function trackerLifecycleReader(
  url: string | undefined,
): TrackerLifecycleReader | undefined {
  if (url === undefined) return undefined;
  const client = getUntypedClient(
    createConsoleClient<AnyTRPCRouter>({
      url,
      timeoutMs: 4000,
      fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
    }),
  );
  return async (identifier) => {
    const input = TrackerLifecycleInputSchema.parse({ identifier });
    const result: unknown = await client.query(TRACKER_ISSUE_LIFECYCLE, input);
    return TrackerLifecycleSchema.parse(result);
  };
}
