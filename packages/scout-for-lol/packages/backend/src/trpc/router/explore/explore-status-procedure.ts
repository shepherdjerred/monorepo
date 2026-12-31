import {
  assertExploreViewer,
  exploreCallerOf,
  isExploreConfigured,
} from "#src/explore/access.ts";
import { exploreStatusFor } from "#src/explore/spending/status.ts";
import { accessRefusalOf, webProcedure } from "#src/trpc/trpc.ts";
import { TRPCError } from "@trpc/server";

/** Whether this person can ask, and what is left of the allowance they use. */
export const exploreStatusProcedure = webProcedure.query(async ({ ctx }) => {
  if (!isExploreConfigured()) {
    return { enabled: false, quota: [] };
  }
  try {
    const viewer = await assertExploreViewer(ctx.user);
    if (viewer.servers.state === "unavailable") {
      // Their chats can be read, but not which allowance they draw from.
      return { enabled: true, servers: "unavailable" as const, quota: [] };
    }
    const status = await exploreStatusFor(exploreCallerOf(viewer).identity);
    return {
      enabled: true,
      servers: "available" as const,
      modelPickerEnabled: status.modelPickerEnabled,
      spending: status.spending,
      quota: status.quota,
    };
  } catch (error) {
    if (error instanceof TRPCError && error.code === "FORBIDDEN") {
      return { enabled: false, refusal: accessRefusalOf(error), quota: [] };
    }
    throw error;
  }
});
