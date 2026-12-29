import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  decryptCookieForAccount,
  encryptCookieForAccount,
  generateSessionToken,
  hashSessionToken,
} from "@shepherdjerred/orange/server/crypto.ts";
import type { HnLoginResult } from "@shepherdjerred/orange/server/hn-proxy/types.ts";
import type { AccountRecord } from "@shepherdjerred/orange/server/store-types.ts";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import {
  authedProcedure,
  buildViewerState,
  publicProcedure,
  runProxyCall,
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  trpc,
  type HnTrpcContext,
  type HnTrpcDeps,
} from "./context.ts";

async function assertLoginAllowed(
  deps: HnTrpcDeps,
  username: string | null,
): Promise<void> {
  if (!(await deps.behavior.loginEnabled())) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Hacker News sign-in is currently disabled",
    });
  }
  if (username === null) return;
  const allowlist = await deps.behavior.loginAllowlist();
  if (allowlist.length === 0) return;
  const lower = username.toLowerCase();
  if (!allowlist.some((allowed) => allowed.toLowerCase() === lower)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This Hacker News account is not permitted to sign in",
    });
  }
}

async function persistSyncedAccountLists(
  deps: HnTrpcDeps,
  account: AccountRecord,
  lists: {
    readonly upvotedIds: readonly number[];
    readonly favoritedIds: readonly number[];
    readonly hiddenIds: readonly number[];
    readonly karma: number | null;
  },
): Promise<void> {
  await Promise.all([
    deps.store.mergeSyncedUpvotes(account.id, lists.upvotedIds),
    deps.store.mergeSyncedFavorites(account.id, lists.favoritedIds),
    deps.store.mergeSyncedHidden(account.id, lists.hiddenIds),
  ]);
  await deps.store.markHnSynced(account.id, lists.karma ?? account.hnKarma);
}

async function syncAccountListsBestEffort(
  deps: HnTrpcDeps,
  account: AccountRecord,
  cookie: string,
): Promise<void> {
  try {
    const lists = await deps.proxy.syncAccountLists(
      account.id,
      cookie,
      account.hnUsername,
    );
    await persistSyncedAccountLists(deps, account, lists);
  } catch (error) {
    reportRepeatingFailure("best_effort_hn_sync_failed", error, {
      operation: "sync-account-lists",
      service: "orange",
    });
  }
}

async function finalizeLogin(
  deps: HnTrpcDeps,
  ctx: HnTrpcContext,
  loginResult: HnLoginResult,
  method: "password" | "cookie",
): Promise<ViewerState> {
  await assertLoginAllowed(deps, loginResult.username);
  const encryptedHnCookie = encryptCookieForAccount(
    loginResult.cookie,
    deps.secrets.cookieEncryptionKey,
    loginResult.username.toLowerCase(),
  );
  const account = await deps.store.upsertAccountLogin({
    hnUsername: loginResult.username,
    encryptedHnCookie,
    hnKarma: loginResult.karma,
  });

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken, deps.secrets.sessionHmacKey);
  await deps.store.createSession({
    accountId: account.id,
    tokenHash,
    userAgent: ctx.userAgent,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });
  ctx.setSessionCookie(rawToken, SESSION_TTL_SECONDS);
  deps.analytics.trackLogin(account.id, method);

  void syncAccountListsBestEffort(deps, account, loginResult.cookie);
  return buildViewerState(account, deps.behavior);
}

async function backfillKarmaIfMissing(
  deps: HnTrpcDeps,
  account: AccountRecord | null,
): Promise<AccountRecord | null> {
  if (account?.hnKarma !== null) return account;
  try {
    const profile = await deps.upstream.getUserProfile(account.hnUsername);
    if (profile === null) return account;
    await deps.store.markHnSynced(account.id, profile.karma);
    return { ...account, hnKarma: profile.karma };
  } catch {
    return account;
  }
}

export function createAuthRouter(deps: HnTrpcDeps) {
  return trpc.router({
    me: publicProcedure.query(async ({ ctx }) => {
      const account = await backfillKarmaIfMissing(
        deps,
        ctx.viewer?.account ?? null,
      );
      return buildViewerState(account, deps.behavior);
    }),

    loginWithPassword: publicProcedure
      .input(
        z.object({
          username: z.string().trim().min(1).max(64),
          password: z.string().min(1).max(256),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await assertLoginAllowed(deps, input.username);
        const loginResult = await runProxyCall(deps, null, () =>
          deps.proxy.loginWithPassword(
            input.username,
            input.password,
            ctx.clientIp,
          ),
        );
        return finalizeLogin(deps, ctx, loginResult, "password");
      }),

    loginWithCookie: publicProcedure
      .input(
        z.object({
          cookie: z.string().trim().min(1).max(2048),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await assertLoginAllowed(deps, null);
        const loginResult = await runProxyCall(deps, null, () =>
          deps.proxy.loginWithCookie(input.cookie, ctx.clientIp),
        );
        return finalizeLogin(deps, ctx, loginResult, "cookie");
      }),

    logout: publicProcedure.mutation(async ({ ctx }) => {
      if (ctx.viewer !== null) {
        await deps.store.deleteSession(ctx.viewer.session.id);
      }
      ctx.clearSessionCookie();
      return { ok: true as const };
    }),

    logoutOtherSessions: authedProcedure.mutation(async ({ ctx }) => {
      await deps.store.deleteAccountSessions(
        ctx.viewer.account.id,
        ctx.viewer.session.id,
      );
      return { ok: true as const };
    }),

    listSessions: authedProcedure.query(({ ctx }) =>
      deps.store.listSessions(ctx.viewer.account.id, ctx.viewer.session.id),
    ),

    revokeSession: authedProcedure
      .input(z.object({ sessionId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const revoked = await deps.store.revokeSession(
          ctx.viewer.account.id,
          input.sessionId,
        );
        if (revoked && input.sessionId === ctx.viewer.session.id) {
          ctx.clearSessionCookie();
        }
        return { revoked };
      }),

    syncHnState: authedProcedure.mutation(async ({ ctx }) => {
      const { account } = ctx.viewer;
      const cookie = decryptCookieForAccount(
        account.encryptedHnCookie,
        deps.secrets.cookieEncryptionKey,
        account.hnUsernameLower,
      );
      const lists = await runProxyCall(deps, account.id, () =>
        deps.proxy.syncAccountLists(account.id, cookie, account.hnUsername),
      );
      await persistSyncedAccountLists(deps, account, lists);
      return {
        upvotedCount: lists.upvotedIds.length,
        favoritedCount: lists.favoritedIds.length,
        syncedAt: new Date().toISOString(),
      };
    }),
  });
}
