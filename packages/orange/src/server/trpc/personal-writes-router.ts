import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { OrangeProxyActionName } from "@shepherdjerred/orange/server/analytics.ts";
import { decryptCookieForAccount } from "@shepherdjerred/orange/server/crypto.ts";
import { HnProxyError } from "@shepherdjerred/orange/server/hn-proxy/types.ts";
import type { AccountRecord } from "@shepherdjerred/orange/server/store-types.ts";
import { invalidateUserThreadsCache } from "@shepherdjerred/orange/server/users/user-threads.ts";
import {
  authedProcedure,
  runProxyCall,
  trpc,
  type HnTrpcDeps,
} from "./context.ts";

export const SavedItemSnapshotFields = {
  itemId: z.number().int().positive(),
  titleSnapshot: z.string().max(300).nullable().optional(),
  urlSnapshot: z.string().max(2048).nullable().optional(),
  authorSnapshot: z.string().max(64).nullable().optional(),
  storyId: z.number().int().positive().nullable().optional(),
};

const CommentMutationTextSchema = z.string().trim().min(1).max(16_000);

export function buildSavedSnapshots(input: {
  readonly titleSnapshot?: string | null | undefined;
  readonly urlSnapshot?: string | null | undefined;
  readonly authorSnapshot?: string | null | undefined;
  readonly storyId?: number | null | undefined;
}): {
  readonly titleSnapshot?: string | null;
  readonly urlSnapshot?: string | null;
  readonly authorSnapshot?: string | null;
  readonly storyId?: number | null;
} {
  return {
    ...(input.titleSnapshot === undefined
      ? {}
      : { titleSnapshot: input.titleSnapshot }),
    ...(input.urlSnapshot === undefined
      ? {}
      : { urlSnapshot: input.urlSnapshot }),
    ...(input.authorSnapshot === undefined
      ? {}
      : { authorSnapshot: input.authorSnapshot }),
    ...(input.storyId === undefined ? {} : { storyId: input.storyId }),
  };
}

function invalidateCommentCaches(
  deps: HnTrpcDeps,
  storyId: number,
  targetId: number,
): void {
  deps.upstream.invalidateItemCache(storyId);
  deps.upstream.invalidateItemCache(targetId);
  invalidateUserThreadsCache(deps.upstream);
}

async function executeHnWrite<T>(
  deps: HnTrpcDeps,
  account: AccountRecord,
  actionName: OrangeProxyActionName,
  action: (cookie: string) => Promise<T>,
): Promise<T> {
  if (!(await deps.behavior.writesEnabled())) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Hacker News write actions are currently disabled",
    });
  }
  if (!account.hnSessionValid) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Your Hacker News session expired. Please sign in again.",
      cause: { hnCode: "HN_SESSION_EXPIRED" },
    });
  }
  const cookie = decryptCookieForAccount(
    account.encryptedHnCookie,
    deps.secrets.cookieEncryptionKey,
    account.hnUsernameLower,
  );
  try {
    const result = await runProxyCall(deps, account.id, () => action(cookie));
    deps.analytics.trackProxyWrite(account.id, actionName, "ok");
    return result;
  } catch (error) {
    const isRateLimited =
      (error instanceof HnProxyError && error.code === "HN_RATE_LIMITED") ||
      (error instanceof TRPCError && error.code === "TOO_MANY_REQUESTS");
    const outcome = deps.proxy.isCircuitOpen()
      ? "circuit_open"
      : isRateLimited
        ? "rate_limited"
        : "error";
    deps.analytics.trackProxyWrite(account.id, actionName, outcome);
    throw error;
  }
}

const StoryAndItemIdInput = z.object({
  itemId: z.number().int().positive(),
  storyId: z.number().int().positive(),
});

function createStoryMutationProcedures(deps: HnTrpcDeps) {
  return {
    editStory: authedProcedure
      .input(
        z.object({
          itemId: z.number().int().positive(),
          title: z.string().trim().min(1).max(80),
          text: z.string().trim().max(16_000).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        await executeHnWrite(deps, account, "edit_story", (cookie) =>
          deps.proxy.editStory(account.id, cookie, input.itemId, {
            title: input.title,
            text: input.text,
          }),
        );
        deps.upstream.invalidateItemCache(input.itemId);
        return { ok: true as const };
      }),

    deleteStory: authedProcedure
      .input(z.object({ itemId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        await executeHnWrite(deps, account, "delete_story", (cookie) =>
          deps.proxy.deleteComment(account.id, cookie, input.itemId),
        );
        deps.upstream.invalidateItemCache(input.itemId);
        return { ok: true as const };
      }),
  };
}

export function createHnActionsRouter(deps: HnTrpcDeps) {
  return trpc.router({
    vote: authedProcedure
      .input(
        z.object({
          itemId: z.number().int().positive(),
          direction: z.enum(["up", "down", "un"]),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        await executeHnWrite(deps, account, "vote", (cookie) =>
          deps.proxy.vote(account.id, cookie, input.itemId, input.direction),
        );
        await deps.store.setUpvotedItem(
          account.id,
          input.itemId,
          input.direction === "up",
        );
        return {
          upvoted: input.direction === "up",
          direction: input.direction,
        };
      }),

    flag: authedProcedure
      .input(
        z.object({
          itemId: z.number().int().positive(),
          storyId: z.number().int().positive(),
          flagged: z.boolean(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        await executeHnWrite(deps, account, "flag", (cookie) =>
          deps.proxy.flag(account.id, cookie, input.itemId, input.flagged),
        );
        invalidateCommentCaches(deps, input.storyId, input.itemId);
        return { flagged: input.flagged };
      }),

    vouch: authedProcedure
      .input(StoryAndItemIdInput)
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        await executeHnWrite(deps, account, "vouch", (cookie) =>
          deps.proxy.vouch(account.id, cookie, input.itemId),
        );
        invalidateCommentCaches(deps, input.storyId, input.itemId);
        return { vouched: true as const };
      }),

    favorite: authedProcedure
      .input(
        z.object({
          ...SavedItemSnapshotFields,
          favorited: z.boolean(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        await executeHnWrite(deps, account, "favorite", (cookie) =>
          deps.proxy.favorite(
            account.id,
            cookie,
            input.itemId,
            input.favorited,
          ),
        );
        await deps.store.setSavedItem(account.id, {
          itemId: input.itemId,
          kind: "HN_FAVORITE",
          saved: input.favorited,
          ...buildSavedSnapshots(input),
        });
        return { favorited: input.favorited };
      }),

    hide: authedProcedure
      .input(
        z.object({
          itemId: z.number().int().positive(),
          hidden: z.boolean(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        await executeHnWrite(deps, account, "hide", (cookie) =>
          deps.proxy.hide(account.id, cookie, input.itemId, input.hidden),
        );
        await deps.store.setHiddenItem(
          account.id,
          input.itemId,
          input.hidden,
          true,
        );
        return { hidden: input.hidden };
      }),

    reply: authedProcedure
      .input(
        z.object({
          parentId: z.number().int().positive(),
          storyId: z.number().int().positive(),
          text: CommentMutationTextSchema,
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        const result = await executeHnWrite(deps, account, "reply", (cookie) =>
          deps.proxy.reply(account.id, cookie, input.parentId, input.text),
        );
        invalidateCommentCaches(deps, input.storyId, input.parentId);
        return { commentId: result.commentId };
      }),

    editComment: authedProcedure
      .input(
        z.object({
          itemId: z.number().int().positive(),
          storyId: z.number().int().positive(),
          text: CommentMutationTextSchema,
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        await executeHnWrite(deps, account, "edit_comment", (cookie) =>
          deps.proxy.editComment(account.id, cookie, input.itemId, input.text),
        );
        invalidateCommentCaches(deps, input.storyId, input.itemId);
        return { ok: true as const };
      }),

    deleteComment: authedProcedure
      .input(StoryAndItemIdInput)
      .mutation(async ({ ctx, input }) => {
        const { account } = ctx.viewer;
        await executeHnWrite(deps, account, "delete_comment", (cookie) =>
          deps.proxy.deleteComment(account.id, cookie, input.itemId),
        );
        invalidateCommentCaches(deps, input.storyId, input.itemId);
        return { ok: true as const };
      }),

    ...createStoryMutationProcedures(deps),

    submit: authedProcedure
      .input(
        z.object({
          title: z.string().trim().min(1).max(80),
          url: z.url().optional(),
          text: z.string().trim().max(16_000).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const rawText = input.text ?? "";
        const normalizedText = rawText.length > 0 ? rawText : undefined;
        if (normalizedText === undefined && input.url === undefined) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Provide either a URL or text for your submission",
          });
        }
        const { account } = ctx.viewer;
        const result = await executeHnWrite(deps, account, "submit", (cookie) =>
          deps.proxy.submitStory(account.id, cookie, {
            title: input.title,
            url: input.url,
            text: normalizedText,
          }),
        );
        return { itemId: result.itemId };
      }),
  });
}
