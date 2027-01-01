import { CaseRefSchema } from "@shepherdjerred/ops-model/support/contract.ts";
import {
  TrackerCreateFromSupportSchema,
  TrackerSearchInputSchema,
} from "@shepherdjerred/ops-model/support/tracker-issues.ts";
import { TrackerFollowupsSchema } from "#src/store/tracker-followups.ts";
import {
  perform,
  readTrackerIssueLifecycle,
  trackerIssueActions,
} from "./context.ts";
import { supportProcedures } from "./procedures.ts";

const { operatorProcedure } = supportProcedures;

export const trackerProcedures = {
  trackerFollowups: operatorProcedure
    .input(TrackerFollowupsSchema)
    .query(({ ctx, input }) =>
      perform(() => ctx.store.trackerFollowups(input)),
    ),
  trackerIssueLifecycle: operatorProcedure
    .input(CaseRefSchema)
    .query(({ ctx, input }) => readTrackerIssueLifecycle(ctx, input.id)),
  trackerFollowupQueue: operatorProcedure
    .input(TrackerFollowupsSchema.omit({ trackerId: true }))
    .query(({ ctx, input }) =>
      perform(() =>
        ctx.store.trackerFollowupQueue(input, ctx.trackerLifecycle),
      ),
    ),
  trackerSearch: operatorProcedure
    .input(TrackerSearchInputSchema)
    .query(({ ctx, input }) => trackerIssueActions.search(ctx, input)),
  trackerCreate: operatorProcedure
    .input(TrackerCreateFromSupportSchema)
    .mutation(({ ctx, input }) =>
      trackerIssueActions.create(ctx, ctx.actor, input),
    ),
};
