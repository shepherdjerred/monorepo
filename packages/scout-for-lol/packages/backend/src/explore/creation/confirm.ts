/**
 * Confirming an entity an Explore agent prepared — the one path every surface
 * uses.
 *
 * The security model in one line: **the model never writes domain state.** It
 * may mint an intent describing a report, subscription or competition; a human
 * confirms it, and this path re-runs the whole authorization decision from
 * scratch. Nothing the model produced is trusted — not the guild (read off the
 * intent row), not the permissions (re-resolved now), not the channel
 * (re-checked against the guild), and not the feature gate (re-read, so
 * revoking it blocks intents that were already prepared).
 *
 * The web confirms through a CSRF-protected tRPC mutation with the person's
 * OAuth session; Discord confirms through a button that only its clicker can
 * press. They differ only in the {@link CreationConfirmer} they pass: where
 * the actor's servers and permissions come from, and what request metadata the
 * audit row carries. Claim, execution, audit and post-commit work are shared,
 * so a confirmation means the same thing wherever it was clicked.
 */

import type { ConfirmationIntent } from "#generated/prisma/client/index.js";
import { captureFirstSubscriptionCreated } from "#src/analytics/guild-lifecycle.ts";
import type { SubscriptionSurface } from "#src/analytics/product-analytics.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import { InitialEntrantsValidationError } from "#src/database/competition/participants.ts";
import { prisma, type Db } from "#src/database/index.ts";
import { recordAudit } from "#src/lib/audit/index.ts";
import { recordCompetitionCreation } from "#src/lib/competitions/create.ts";
import {
  claimAndExecute,
  type ClaimRefusal,
} from "#src/lib/confirmation-intent/claim.ts";
import {
  executeCreationIntent,
  type CreationIntentOutcome,
  type CreationPostCommit,
} from "#src/lib/confirmation-intent/creation.ts";
import {
  asCreationIntentPayload,
  readConfirmationIntentPayload,
} from "#src/lib/confirmation-intent/payload.ts";
import { runBackfillAfterCommit } from "#src/lib/subscription/add.ts";
import { notifyReportScheduleReconciler } from "#src/reports/schedule/temporal-schedules.ts";
import { assertChannelInGuild } from "#src/trpc/guild-guard.ts";
import { asCompetitionBadRequest } from "#src/trpc/router/competitions/competition-router-helpers.ts";
import { requireActorIntent } from "#src/trpc/router/explore/explore-intent-access.ts";
import {
  CreationIntentOverridesSchema,
  CreationIntentPayloadSchema,
  DiscordGuildIdSchema,
  P,
  type CreationIntentKind,
  type CreationIntentOverrides,
  type CreationIntentPayload,
  type DiscordAccountId,
  type DiscordGuildId,
  type Permission,
  type PermissionDeniedCause,
  type PermissionSet,
} from "@scout-for-lol/data";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

/** Who is confirming, and how this surface learns what they may do. */
export type CreationConfirmer = {
  readonly actorId: DiscordAccountId;
  /** The servers whose intents this actor may see. */
  readonly guildIds: readonly DiscordGuildId[];
  /** The actor's permissions in one guild, resolved now. Throws as the resolvers do. */
  readonly resolvePermissions: (
    guildId: DiscordGuildId,
  ) => Promise<PermissionSet>;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly surface: SubscriptionSurface;
};

/** The permission each creation kind requires, in the guild on the intent. */
export const CREATE_PERMISSION: Record<CreationIntentKind, Permission> = {
  report: P("reports", "create"),
  subscription: P("subscriptions", "create"),
  competition: P("competitions", "create"),
  report_update: P("reports", "update"),
  subscription_update: P("subscriptions", "update"),
};

function rejectUnsupportedOverrides(
  kind: CreationIntentKind,
  overrides: CreationIntentOverrides,
  allowed: ReadonlySet<string>,
): void {
  const disallowed = Object.entries(overrides)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
    .filter((key) => !allowed.has(key));
  if (disallowed.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Overrides ${disallowed.join(", ")} are not supported for ${kind} confirmations.`,
    });
  }
}

function definedEntries(record: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined),
  );
}

function mergeOverridesForKind(
  payload: CreationIntentPayload,
  overrides: CreationIntentOverrides,
): unknown {
  switch (payload.kind) {
    case "report":
    case "report_update": {
      rejectUnsupportedOverrides(
        payload.kind,
        overrides,
        new Set(["title", "channelId", "cronExpression", "scheduleTimezone"]),
      );
      return {
        ...payload,
        ...definedEntries({
          title: overrides.title,
          channelId: overrides.channelId,
          cronExpression: overrides.cronExpression,
          scheduleTimezone: overrides.scheduleTimezone,
        }),
      };
    }
    case "subscription": {
      rejectUnsupportedOverrides(
        payload.kind,
        overrides,
        new Set(["channelId"]),
      );
      return {
        ...payload,
        ...definedEntries({ channelId: overrides.channelId }),
      };
    }
    case "subscription_update": {
      rejectUnsupportedOverrides(
        payload.kind,
        overrides,
        new Set(["channelId"]),
      );
      return {
        ...payload,
        ...definedEntries({ toChannelId: overrides.channelId }),
      };
    }
    case "competition": {
      rejectUnsupportedOverrides(
        payload.kind,
        overrides,
        new Set(["title", "channelId", "includeAllTrackedPlayers"]),
      );
      return {
        ...payload,
        ...definedEntries({
          title: overrides.title,
          channelId: overrides.channelId,
          includeAllTrackedPlayers: overrides.includeAllTrackedPlayers,
        }),
      };
    }
  }
}

/**
 * Merge human-supplied card edits into a loaded intent payload and re-validate
 * against the strict discriminated payload schema.
 *
 * Runs BEFORE authorization, channel-in-guild verification, and claim so that
 * any forged/invalid override is rejected before touching state.
 */
export function applyCreationIntentOverrides(
  payload: CreationIntentPayload,
  rawOverrides: CreationIntentOverrides | undefined,
): CreationIntentPayload {
  if (rawOverrides === undefined) return payload;
  const parsedOverrides = CreationIntentOverridesSchema.safeParse(rawOverrides);
  if (!parsedOverrides.success) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: parsedOverrides.error.issues
        .map((issue) => issue.message)
        .join("; "),
    });
  }
  const overrides = parsedOverrides.data;
  if (!Object.values(overrides).some((value) => value !== undefined)) {
    return payload;
  }
  const merged = mergeOverridesForKind(payload, overrides);
  const validated = CreationIntentPayloadSchema.safeParse(merged);
  if (!validated.success) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: validated.error.issues.map((issue) => issue.message).join("; "),
    });
  }
  return validated.data;
}

export type LoadedCreationIntent = {
  intent: ConfirmationIntent;
  payload: CreationIntentPayload;
  /** The guild on the intent row — authoritative for every later check. */
  guildId: DiscordGuildId;
  userId: DiscordAccountId;
};

/**
 * Prove the confirmer may see this intent at all, that the feature is still
 * enabled for its guild, and that it really is a creation intent.
 */
export async function loadCreationIntent(
  confirmer: Pick<CreationConfirmer, "actorId" | "guildIds">,
  intentId: string,
): Promise<LoadedCreationIntent> {
  const intent = await requireActorIntent({
    intentId,
    guildIds: [...confirmer.guildIds],
    discordId: confirmer.actorId,
  });
  const guildId = DiscordGuildIdSchema.parse(intent.serverId);
  const payload = asCreationIntentPayload(
    readConfirmationIntentPayload(intent),
  );
  if (payload === null) {
    // Non-creation intents (dares and operations) have their own confirm paths
    // with their own rules; they must not be executable through this one.
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "That confirmation does not create anything.",
    });
  }
  if (payload.guildId !== guildId) {
    // The mint path derives the column from the payload, so a disagreement is
    // a broken writer rather than user input — fail loudly instead of picking
    // a side.
    throw new Error(
      `Confirmation intent ${intent.id} stores guild ${intent.serverId} but its payload declares ${payload.guildId}.`,
    );
  }
  return { intent, payload, guildId, userId: confirmer.actorId };
}

/** Explore creation is an operator switch, read now rather than when prepared. */
export async function requireCreationEnabled(
  guildId: DiscordGuildId,
): Promise<void> {
  if (!(await isPolicyEnabled("explore_creation_enabled", { server: guildId })))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Creating things from Explore is not enabled for this server.",
    });
}

/**
 * The authoritative RBAC decision, re-run now.
 *
 * The confirmer's resolver throws by itself for a non-member (FORBIDDEN), an
 * uninstalled guild (NOT_FOUND), and a Discord outage (UNAUTHORIZED /
 * SERVICE_UNAVAILABLE). Those propagate untouched: an outage is not a
 * permission answer and must never be reported as one.
 */
async function authorizeCreation(
  confirmer: CreationConfirmer,
  loaded: LoadedCreationIntent,
): Promise<PermissionSet> {
  const permissions = await confirmer.resolvePermissions(loaded.guildId);
  const required = CREATE_PERMISSION[loaded.payload.kind];
  if (!permissions.canAny(required)) {
    const cause: PermissionDeniedCause = { missingPermission: required };
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Missing permission ${required.resource}:${required.action}`,
      cause,
    });
  }
  // The competition sub-gates (competitions:invite / competitions:schedule) and
  // the creation rate limit live inside `createCompetitionForActor`, which
  // receives this same PermissionSet — re-checking them here would be a second
  // copy of a reviewed policy. A report_update that keeps its channel has no
  // channel to re-check; its exists/system-managed checks run inside the
  // claim transaction in `updateReportInTransaction`.
  const targetChannelId =
    loaded.payload.kind === "subscription_update"
      ? loaded.payload.toChannelId
      : loaded.payload.channelId;
  if (targetChannelId !== undefined) {
    await assertChannelInGuild({
      guildId: loaded.guildId,
      channelId: targetChannelId,
    });
  }
  return permissions;
}

async function runPostCommit(params: {
  surface: SubscriptionSurface;
  postCommit: CreationPostCommit | null;
  permissions: PermissionSet;
  guildId: DiscordGuildId;
  ownerId: DiscordAccountId;
  initialHistoryImportEnabled: boolean;
}): Promise<void> {
  const { postCommit } = params;
  if (postCommit === null) return;
  if (postCommit.kind === "report") {
    await notifyReportScheduleReconciler();
    return;
  }
  if (postCommit.kind === "competition") {
    recordCompetitionCreation({
      permissions: params.permissions,
      guildId: params.guildId,
      ownerId: params.ownerId,
    });
    return;
  }
  if (postCommit.firstSubscription) {
    await captureFirstSubscriptionCreated(params.guildId, params.surface);
  }
  if (!params.initialHistoryImportEnabled) {
    void runBackfillAfterCommit({
      alias: postCommit.alias,
      puuid: postCommit.puuid,
      region: postCommit.region,
      discordUserId: postCommit.discordUserId,
    });
  }
}

/**
 * Run the claim, turning a prepared payload's own invalidity into an answer.
 *
 * A competition intent carries model-authored dates and entrant ids, so a
 * reversed range, or an entrant removed between preparing and confirming, is
 * expected input at this boundary rather than a broken caller.
 * `createCompetitionForActor` deliberately lets both throw so the transaction
 * rolls back instead of committing a half-enrolled competition — and that
 * rollback takes the claim with it, so without this the person would get a 500
 * and the same 500 on every retry until the intent expired.
 *
 * Rolling the claim back is the right half of that behaviour and is kept: the
 * intent is left to expire rather than burned by a failure, and the refusal
 * carries the same message the web form would have given.
 */
async function claimCreation<Result>(
  run: (tx: Db) => Promise<Result>,
  input: {
    intentId: string;
    serverId: DiscordGuildId;
    actorDiscordId: DiscordAccountId;
  },
): Promise<Result | ClaimRefusal> {
  try {
    return await claimAndExecute(
      prisma,
      {
        intentId: input.intentId,
        serverId: input.serverId,
        actorDiscordId: input.actorDiscordId,
        now: new Date(),
      },
      run,
    );
  } catch (error) {
    if (
      error instanceof InitialEntrantsValidationError ||
      error instanceof z.ZodError
    ) {
      asCompetitionBadRequest(error);
    }
    throw error;
  }
}

/** Confirm one creation intent on behalf of `confirmer`. */
export async function confirmCreation(input: {
  readonly intentId: string;
  readonly confirmer: CreationConfirmer;
  readonly overrides?: CreationIntentOverrides | undefined;
}): Promise<CreationIntentOutcome | ClaimRefusal> {
  const { confirmer } = input;
  const loaded = await loadCreationIntent(confirmer, input.intentId);
  // A confirmed card replays what it did before any check that only matters
  // for a new creation: a channel deleted, a permission revoked or the
  // feature switched off since must not turn "it was created" into a refusal.
  if (loaded.intent.consumedAt !== null) {
    return {
      kind: "already_consumed",
      result:
        loaded.intent.resultJson === null
          ? null
          : JSON.parse(loaded.intent.resultJson),
    };
  }
  await requireCreationEnabled(loaded.guildId);
  const effectivePayload = applyCreationIntentOverrides(
    loaded.payload,
    input.overrides,
  );
  const effectiveLoaded: LoadedCreationIntent = {
    ...loaded,
    payload: effectivePayload,
  };
  const permissions = await authorizeCreation(confirmer, effectiveLoaded);
  // An operator control, so it is read now rather than frozen when the intent
  // was prepared.
  const initialHistoryImportEnabled = await isPolicyEnabled(
    "initial_match_history_import_enabled",
    { server: loaded.guildId },
  );

  // Captured out of the transaction callback rather than returned, so the
  // stored replay result stays the outcome the client sees and a replayed
  // confirmation repeats no side effects.
  const captured: { postCommit: CreationPostCommit | null } = {
    postCommit: null,
  };
  const outcome = await claimCreation(
    async (tx) => {
      const executed = await executeCreationIntent(tx, {
        payload: effectivePayload,
        guildId: loaded.guildId,
        actorDiscordId: loaded.userId,
        permissions,
        initialHistoryImportEnabled,
      });
      captured.postCommit = executed.postCommit;
      if (executed.audit !== null) {
        await recordAudit(
          {
            ...executed.audit,
            actorDiscordId: confirmer.actorId,
            serverId: loaded.guildId,
            ipAddress: confirmer.ipAddress,
            userAgent: confirmer.userAgent,
          },
          tx,
        );
      }
      return executed.outcome;
    },
    {
      intentId: loaded.intent.id,
      serverId: loaded.guildId,
      actorDiscordId: loaded.userId,
    },
  );

  await runPostCommit({
    surface: confirmer.surface,
    postCommit: captured.postCommit,
    permissions,
    guildId: loaded.guildId,
    ownerId: loaded.userId,
    initialHistoryImportEnabled,
  });
  return outcome;
}
