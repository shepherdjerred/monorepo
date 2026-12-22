import type {
  CreationIntentPayload,
  DiscordAccountId,
  DiscordChannelId,
  DiscordGuildId,
} from "@scout-for-lol/data";
import type { Db } from "#src/database/index.ts";
import type { AuditDetail } from "#src/lib/audit/audited-mutation.ts";
import { setSubscriptionFilters } from "#src/lib/subscription/filters.ts";
import { moveSubscription } from "#src/lib/subscription/move.ts";

type SubscriptionUpdateOutcome =
  | {
      kind: "updated";
      entity: "subscription";
      entityId: number;
      guildId: DiscordGuildId;
    }
  | { kind: "invalid_configuration"; message: string };

type SubscriptionUpdateExecution = {
  outcome: SubscriptionUpdateOutcome;
  audit: AuditDetail | null;
  postCommit: null;
};

type SubscriptionUpdatePayload = Extract<
  CreationIntentPayload,
  { kind: "subscription_update" }
>;

type MatchedSubscription = {
  id: number;
  channelId: DiscordChannelId;
  player: { alias: string };
};

async function applySubscriptionUpdateToRow(
  tx: Db,
  sub: MatchedSubscription,
  params: {
    guildId: DiscordGuildId;
    actorDiscordId: DiscordAccountId;
    payload: SubscriptionUpdatePayload;
  },
): Promise<{ moved: boolean; filtered: boolean }> {
  const { guildId, actorDiscordId, payload } = params;
  let effectiveChannelId = sub.channelId;
  let moved = false;

  if (
    payload.toChannelId !== undefined &&
    sub.channelId !== payload.toChannelId
  ) {
    const moveResult = await moveSubscription(
      {
        guildId,
        alias: sub.player.alias,
        fromChannelId: sub.channelId,
        toChannelId: payload.toChannelId,
        actorDiscordId,
      },
      tx,
    );
    if (moveResult.kind === "internal-error") {
      throw new Error(
        `Subscription move failed for ${sub.player.alias}: ${moveResult.message}`,
      );
    }
    if (moveResult.kind === "moved") {
      effectiveChannelId = payload.toChannelId;
      moved = true;
    }
  }

  let filtered = false;
  if (payload.filters !== undefined) {
    const filterResult = await setSubscriptionFilters(
      {
        guildId,
        channelId: effectiveChannelId,
        alias: sub.player.alias,
        filters: payload.filters,
        actorDiscordId,
      },
      tx,
    );
    if (filterResult.kind === "internal-error") {
      throw new Error(
        `Subscription filter update failed for ${sub.player.alias}: ${filterResult.message}`,
      );
    }
    filtered = filterResult.kind === "updated";
  }

  return { moved, filtered };
}

function subscriptionUpdateAuditAction(
  movedCount: number,
  aliases: SubscriptionUpdatePayload["aliases"],
) {
  if (movedCount > 0) return "SUBSCRIPTION_MOVE" as const;
  return aliases === "all"
    ? ("SUBSCRIPTION_BULK_SET_FILTERS" as const)
    : ("SUBSCRIPTION_SET_FILTERS" as const);
}

function invalidSubscriptionUpdate(
  message: string,
): SubscriptionUpdateExecution {
  return {
    outcome: { kind: "invalid_configuration", message },
    audit: null,
    postCommit: null,
  };
}

async function findMatchedSubscriptions(
  tx: Db,
  guildId: DiscordGuildId,
  payload: SubscriptionUpdatePayload,
): Promise<MatchedSubscription[]> {
  return await tx.subscription.findMany({
    where: {
      serverId: guildId,
      ...(payload.fromChannelId === undefined
        ? {}
        : { channelId: payload.fromChannelId }),
      ...(payload.aliases === "all"
        ? {}
        : { player: { alias: { in: payload.aliases } } }),
    },
    include: { player: { select: { alias: true } } },
    orderBy: { id: "asc" },
  });
}

async function applyUpdatesToMatched(
  tx: Db,
  matched: readonly MatchedSubscription[],
  params: {
    guildId: DiscordGuildId;
    actorDiscordId: DiscordAccountId;
    payload: SubscriptionUpdatePayload;
  },
) {
  let movedCount = 0;
  let filteredCount = 0;
  let firstUpdatedId: number | null = null;
  const updatedAliases: string[] = [];

  for (const sub of matched) {
    const result = await applySubscriptionUpdateToRow(tx, sub, params);
    if (result.moved) movedCount += 1;
    if (result.filtered) filteredCount += 1;
    if (result.moved || result.filtered) {
      firstUpdatedId ??= sub.id;
      updatedAliases.push(sub.player.alias);
    }
  }

  return { movedCount, filteredCount, firstUpdatedId, updatedAliases };
}

function resolveAuditTargetChannel(
  payload: SubscriptionUpdatePayload,
  matched: readonly MatchedSubscription[],
): DiscordChannelId | null {
  return (
    payload.toChannelId ??
    payload.fromChannelId ??
    matched[0]?.channelId ??
    null
  );
}

export async function executeSubscriptionUpdate(
  tx: Db,
  params: {
    payload: SubscriptionUpdatePayload;
    guildId: DiscordGuildId;
    actorDiscordId: DiscordAccountId;
  },
): Promise<SubscriptionUpdateExecution> {
  const { payload, guildId, actorDiscordId } = params;
  if (payload.toChannelId === undefined && payload.filters === undefined) {
    return invalidSubscriptionUpdate(
      "That update changes nothing, so subscriptions were left as they are.",
    );
  }

  const matched = await findMatchedSubscriptions(tx, guildId, payload);
  if (matched.length === 0) {
    return invalidSubscriptionUpdate(
      "No matching player feeds were found in this server. Nothing was changed.",
    );
  }

  const summary = await applyUpdatesToMatched(tx, matched, {
    guildId,
    actorDiscordId,
    payload,
  });
  if (summary.firstUpdatedId === null) {
    return invalidSubscriptionUpdate(
      "Every matching feed was already in the destination channel. Nothing was changed.",
    );
  }

  return {
    outcome: {
      kind: "updated",
      entity: "subscription",
      entityId: summary.firstUpdatedId,
      guildId,
    },
    audit: {
      action: subscriptionUpdateAuditAction(
        summary.movedCount,
        payload.aliases,
      ),
      targetChannelId: resolveAuditTargetChannel(payload, matched),
      payload: {
        aliases: summary.updatedAliases,
        fromChannelId: payload.fromChannelId ?? null,
        toChannelId: payload.toChannelId ?? null,
        movedCount: summary.movedCount,
        filteredCount: summary.filteredCount,
        filters: payload.filters ?? null,
        via: "explore",
      },
    },
    postCommit: null,
  };
}
