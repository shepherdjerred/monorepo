import { z } from "zod";
import { loadSavedItems } from "@shepherdjerred/orange/server/saved-items.ts";
import {
  AccountPreferencesPatchSchema,
  MuteFilterKindSchema,
  SavedKindSchema,
  UpsertUserNoteInputSchema,
  type AccountPreferences,
  type SummarizedAccountItem,
} from "@shepherdjerred/orange/shared/types.ts";
import { authedProcedure, trpc, type HnTrpcDeps } from "./context.ts";
import {
  buildSavedSnapshots,
  createHnActionsRouter,
  SavedItemSnapshotFields,
} from "./personal-writes-router.ts";

const ImportNoteInputSchema = UpsertUserNoteInputSchema.extend({
  tag: z
    .string()
    .trim()
    .max(24)
    .nullable()
    .optional()
    .transform((v) =>
      v === undefined || v === null || v.length === 0 ? null : v,
    ),
});

function stripUndefinedPreferences(input: {
  readonly defaultHome?: AccountPreferences["defaultHome"] | undefined;
  readonly chronoFilter?: AccountPreferences["chronoFilter"] | undefined;
  readonly palette?: AccountPreferences["palette"] | undefined;
  readonly colorMode?: AccountPreferences["colorMode"] | undefined;
  readonly showKnownUsers?: boolean | undefined;
  readonly archiveProvider?: AccountPreferences["archiveProvider"] | undefined;
  readonly xMirrorPreference?:
    | AccountPreferences["xMirrorPreference"]
    | undefined;
  readonly dimMutedSubmissions?: boolean | undefined;
  readonly openExternalInNewTab?: boolean | undefined;
}): Partial<AccountPreferences> {
  return {
    ...(input.defaultHome === undefined
      ? {}
      : { defaultHome: input.defaultHome }),
    ...(input.chronoFilter === undefined
      ? {}
      : { chronoFilter: input.chronoFilter }),
    ...(input.palette === undefined ? {} : { palette: input.palette }),
    ...(input.colorMode === undefined ? {} : { colorMode: input.colorMode }),
    ...(input.showKnownUsers === undefined
      ? {}
      : { showKnownUsers: input.showKnownUsers }),
    ...(input.archiveProvider === undefined
      ? {}
      : { archiveProvider: input.archiveProvider }),
    ...(input.xMirrorPreference === undefined
      ? {}
      : { xMirrorPreference: input.xMirrorPreference }),
    ...(input.dimMutedSubmissions === undefined
      ? {}
      : { dimMutedSubmissions: input.dimMutedSubmissions }),
    ...(input.openExternalInNewTab === undefined
      ? {}
      : { openExternalInNewTab: input.openExternalInNewTab }),
  };
}

function createNotesRouter(deps: HnTrpcDeps) {
  return trpc.router({
    list: authedProcedure.query(({ ctx }) =>
      deps.store.listUserNotes(ctx.viewer.account.id),
    ),

    upsert: authedProcedure
      .input(UpsertUserNoteInputSchema)
      .mutation(({ ctx, input }) =>
        deps.store.upsertUserNote(ctx.viewer.account.id, input),
      ),

    delete: authedProcedure
      .input(z.object({ targetUsername: z.string().trim().min(1).max(64) }))
      .mutation(async ({ ctx, input }) => ({
        deleted: await deps.store.deleteUserNote(
          ctx.viewer.account.id,
          input.targetUsername,
        ),
      })),

    exportJson: authedProcedure.query(async ({ ctx }) => {
      const [userNotes, muteFilters] = await Promise.all([
        deps.store.listUserNotes(ctx.viewer.account.id),
        deps.store.listMuteFilters(ctx.viewer.account.id),
      ]);
      return {
        version: 1 as const,
        exportedAt: new Date().toISOString(),
        notes: userNotes,
        muteFilters,
      };
    }),

    importJson: authedProcedure
      .input(
        z.object({
          notes: z.array(ImportNoteInputSchema).max(5000),
          muteFilters: z
            .array(
              z.object({
                kind: MuteFilterKindSchema,
                pattern: z.string().trim().min(1).max(120),
              }),
            )
            .max(500)
            .optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const accountId = ctx.viewer.account.id;
        for (const note of input.notes) {
          await deps.store.upsertUserNote(accountId, note);
        }
        const filters = input.muteFilters ?? [];
        for (const filter of filters) {
          await deps.store.addMuteFilter(
            accountId,
            filter.kind,
            filter.pattern,
          );
        }
        return {
          importedNotes: input.notes.length,
          importedFilters: filters.length,
        };
      }),
  });
}

async function summarizeAccountIds(
  deps: HnTrpcDeps,
  ids: readonly number[],
): Promise<readonly SummarizedAccountItem[]> {
  if (ids.length === 0) return [];
  const summaries = await deps.upstream.getItemSummaries(ids);
  const byId = new Map(summaries.map((s) => [s.id, s]));
  return ids.map((id) => {
    const s = byId.get(id);
    return {
      id,
      title: s?.title ?? null,
      url: s?.url ?? null,
      by: s?.by ?? null,
      excerpt: s?.excerpt ?? null,
      storyId: s?.storyId ?? null,
    };
  });
}

function createLibraryRouter(deps: HnTrpcDeps) {
  return trpc.router({
    listSaved: authedProcedure
      .input(z.object({ kind: SavedKindSchema.optional() }).optional())
      .query(({ ctx, input }) =>
        loadSavedItems(deps, ctx.viewer.account.id, input?.kind),
      ),

    listUpvoted: authedProcedure.query(async ({ ctx }) => {
      const ids = await deps.store.listUpvotedItemIds(ctx.viewer.account.id);
      return summarizeAccountIds(deps, ids);
    }),

    listHidden: authedProcedure.query(async ({ ctx }) => {
      const ids = await deps.store.listHiddenItemIds(ctx.viewer.account.id);
      return summarizeAccountIds(deps, ids);
    }),

    toggleBookmark: authedProcedure
      .input(
        z.object({
          ...SavedItemSnapshotFields,
          saved: z.boolean(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await deps.store.setSavedItem(ctx.viewer.account.id, {
          itemId: input.itemId,
          kind: "BOOKMARK",
          saved: input.saved,
          ...buildSavedSnapshots(input),
        });
        return { saved: input.saved };
      }),

    toggleLocalHide: authedProcedure
      .input(
        z.object({
          itemId: z.number().int().positive(),
          hidden: z.boolean(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await deps.store.setHiddenItem(
          ctx.viewer.account.id,
          input.itemId,
          input.hidden,
          false,
        );
        return { hidden: input.hidden };
      }),

    listMuteFilters: authedProcedure.query(({ ctx }) =>
      deps.store.listMuteFilters(ctx.viewer.account.id),
    ),

    addMuteFilter: authedProcedure
      .input(
        z.object({
          kind: MuteFilterKindSchema,
          pattern: z.string().trim().min(1).max(120),
        }),
      )
      .mutation(({ ctx, input }) =>
        deps.store.addMuteFilter(
          ctx.viewer.account.id,
          input.kind,
          input.pattern,
        ),
      ),

    removeMuteFilter: authedProcedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => ({
        removed: await deps.store.removeMuteFilter(
          ctx.viewer.account.id,
          input.id,
        ),
      })),

    updatePreferences: authedProcedure
      .input(AccountPreferencesPatchSchema)
      .mutation(({ ctx, input }) =>
        deps.store.updatePreferences(
          ctx.viewer.account.id,
          stripUndefinedPreferences(input),
        ),
      ),
  });
}

export function createPersonalRouters(deps: HnTrpcDeps) {
  return {
    notes: createNotesRouter(deps),
    library: createLibraryRouter(deps),
    hnActions: createHnActionsRouter(deps),
  };
}
