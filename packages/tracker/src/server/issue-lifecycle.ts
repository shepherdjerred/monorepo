import {
  TrackerLifecycleInputSchema,
  TrackerLifecycleSchema,
} from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";
import { parseIdentifier } from "#domain/issue.ts";
import { procedure } from "./rpc.ts";

export const issueLifecycle = procedure
  .input(TrackerLifecycleInputSchema)
  .output(TrackerLifecycleSchema)
  .query(async ({ ctx, input }) => {
    const { teamKey, number } = parseIdentifier(input.identifier);
    const issue = await ctx.issues.database.issue.findFirst({
      where: { team: { key: teamKey }, number },
      select: {
        state: { select: { type: true } },
        completedAt: true,
        canceledAt: true,
      },
    });
    if (issue === null) return null;

    const kind = issue.state.type;
    if (kind !== "completed" && kind !== "canceled") {
      return { kind: "other" } as const;
    }
    const closedAt =
      kind === "completed" ? issue.completedAt : issue.canceledAt;
    if (closedAt === null)
      throw new Error("Terminal Tracker issue lacks a transition timestamp");
    return { kind, closedAt: closedAt.toISOString() };
  });
