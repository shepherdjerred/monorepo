import type { ConsoleTRPCContext } from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import type {
  Environment,
  Principal,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { TrackerLifecycleReader } from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";
import type { TrackerIssueClient } from "@shepherdjerred/ops-model/support/tracker-issues.ts";
import type { CodeDraftGenerator } from "#code-drafts/generate.ts";
import type { SupportStore } from "#src/store/index.ts";
import { SupportStoreError } from "#src/store/primitives.ts";

export type Context = ConsoleTRPCContext & {
  readonly request: Request;
  readonly store: SupportStore;
  readonly repliesEnabled: () => Promise<boolean>;
  readonly codeDrafts?: CodeDraftGenerator | undefined;
  readonly codeDraftsEnabled: () => Promise<boolean>;
  readonly trackerLifecycle?: TrackerLifecycleReader | undefined;
  readonly trackerIssues?: TrackerIssueClient | undefined;
  readonly missingScoutCredentials: (environment: Environment) => string[];
};

export async function perform<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof SupportStoreError) {
      throw new TRPCError({ code: error.code, message: error.message });
    }
    // Driver errors can contain SQL, connection details or support content.
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Support storage operation failed",
    });
  }
}

export async function readTrackerIssueLifecycle(ctx: Context, caseId: string) {
  const trackerId = await perform(() => ctx.store.confirmedTrackerLink(caseId));
  if (trackerId === null) return null;
  try {
    if (ctx.trackerLifecycle === undefined)
      throw new Error("Tracker lifecycle reader is unavailable");
    return { trackerId, lifecycle: await ctx.trackerLifecycle(trackerId) };
  } catch (error) {
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "Tracker status unavailable",
      cause: error,
    });
  }
}

function trackerIssues(ctx: Context): TrackerIssueClient {
  if (ctx.trackerIssues === undefined)
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "Tracker issue service is unavailable",
    });
  return ctx.trackerIssues;
}

export const trackerIssueActions = {
  create(
    ctx: Context,
    actor: Principal,
    input: Parameters<SupportStore["trackerCreate"]>[1],
  ) {
    const tracker = trackerIssues(ctx);
    return perform(() => ctx.store.trackerCreate(actor, input, tracker.create));
  },
  async search(
    ctx: Context,
    input: Parameters<TrackerIssueClient["search"]>[0],
  ) {
    const result = await trackerIssues(ctx).search(input);
    if (!result.ok)
      throw new TRPCError({ code: result.code, message: result.message });
    return result.data;
  },
};
