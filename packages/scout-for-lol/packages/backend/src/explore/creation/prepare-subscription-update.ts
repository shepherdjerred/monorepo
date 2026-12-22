import {
  P,
  QueueTypeSchema,
  describeSubscriptionFilters,
  type CreationIntentPayload,
  type QueueType,
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import {
  creationRefusal,
  lookupGuildAccess,
  mintCreationIntent,
  postableChannelName,
  requirePostableChannel,
  type CreationToolContext,
} from "#src/explore/creation/context.ts";
import {
  PrepareSubscriptionUpdateToolInputSchema,
  type CreationPrepareResult,
} from "#src/explore/creation/schemas.ts";

const ARAM_QUEUES: ReadonlySet<QueueType> = new Set<QueueType>([
  "aram",
  "aram clash",
  "aram mayhem",
  "classic aram mayhem",
]);

/** Every queue Scout knows except the ARAM family. */
export const NON_ARAM_QUEUES: readonly QueueType[] =
  QueueTypeSchema.options.filter((queue) => !ARAM_QUEUES.has(queue));

function resolveRequestedFilters(input: {
  excludeAram?: boolean | undefined;
  queues?: readonly QueueType[] | null | undefined;
}):
  | {
      readonly kind: "ok";
      readonly filters: SubscriptionFilterSpec | null | undefined;
    }
  | { readonly kind: "error"; readonly message: string } {
  if (input.excludeAram !== undefined && input.queues !== undefined) {
    return {
      kind: "error",
      message:
        "Specify either excludeAram or queues, not both. Choose one and prepare the update again.",
    };
  }
  if (input.excludeAram === true) {
    return {
      kind: "ok",
      filters: {
        version: 1,
        filters: [{ type: "queue", queues: [...NON_ARAM_QUEUES] }],
      },
    };
  }
  if (input.excludeAram === false || input.queues === null) {
    return { kind: "ok", filters: null };
  }
  if (input.queues !== undefined) {
    return {
      kind: "ok",
      filters: {
        version: 1,
        filters: [{ type: "queue", queues: [...new Set(input.queues)] }],
      },
    };
  }
  return { kind: "ok", filters: undefined };
}

type ParsedSubscriptionUpdate = ReturnType<
  typeof PrepareSubscriptionUpdateToolInputSchema.parse
>;

type ValidatedUpdateRequest =
  | {
      readonly kind: "ok";
      readonly aliases: "all" | string[];
      readonly filters: SubscriptionFilterSpec | null | undefined;
    }
  | { readonly kind: "refused"; readonly result: CreationPrepareResult };

function validateUpdateRequest(
  parsed: ParsedSubscriptionUpdate,
): ValidatedUpdateRequest {
  const resolvedFilters = resolveRequestedFilters({
    excludeAram: parsed.excludeAram,
    queues: parsed.queues,
  });
  if (resolvedFilters.kind === "error") {
    return {
      kind: "refused",
      result: creationRefusal("invalid", resolvedFilters.message),
    };
  }
  if (
    parsed.toChannelId === undefined &&
    resolvedFilters.filters === undefined
  ) {
    return {
      kind: "refused",
      result: creationRefusal(
        "invalid",
        "That update changes nothing. Specify toChannelId to move feeds, or excludeAram / queues to update queue filters.",
      ),
    };
  }
  if (
    parsed.fromChannelId !== undefined &&
    parsed.toChannelId !== undefined &&
    parsed.fromChannelId === parsed.toChannelId
  ) {
    return {
      kind: "refused",
      result: creationRefusal(
        "invalid",
        "The source and destination channels are the same. Pick a different channel to move feeds into.",
      ),
    };
  }
  const fallbackAliases =
    parsed.fromChannelId === undefined ? undefined : ("all" as const);
  const aliases = parsed.aliases ?? fallbackAliases;
  if (aliases === undefined) {
    return {
      kind: "refused",
      result: creationRefusal(
        "invalid",
        'Specify which player aliases to update, "all", or a fromChannelId.',
      ),
    };
  }
  return { kind: "ok", aliases, filters: resolvedFilters.filters };
}

async function missingAliasRefusal(
  context: CreationToolContext,
  input: {
    guildId: ParsedSubscriptionUpdate["guildId"];
    guildName: string;
    aliases: "all" | string[];
  },
): Promise<CreationPrepareResult | null> {
  if (input.aliases === "all") return null;
  const existingPlayers = await context.db.player.findMany({
    where: { serverId: input.guildId, alias: { in: input.aliases } },
    select: { alias: true },
  });
  const known = new Set(existingPlayers.map((player) => player.alias));
  const missing = input.aliases.filter((alias) => !known.has(alias));
  return missing.length === 0
    ? null
    : creationRefusal(
        "invalid",
        `No tracked player(s) named ${missing.map((name) => `"${name}"`).join(", ")} exist in ${input.guildName}. Use get_server_setup to check exact tracked player names.`,
      );
}

async function buildUpdateSummary(
  context: CreationToolContext,
  input: {
    parsed: ParsedSubscriptionUpdate;
    guildName: string;
    aliases: "all" | string[];
    matchedCount: number;
    filters: SubscriptionFilterSpec | null | undefined;
  },
): Promise<string> {
  const { parsed, guildName, aliases, matchedCount, filters } = input;
  const parts: string[] = [];
  if (parsed.toChannelId !== undefined) {
    const destination = await postableChannelName(
      context,
      parsed.guildId,
      parsed.toChannelId,
    );
    const fromSuffix =
      parsed.fromChannelId === undefined
        ? ""
        : ` from #${await postableChannelName(context, parsed.guildId, parsed.fromChannelId)}`;
    parts.push(`move${fromSuffix} to #${destination}`);
  }
  if (filters !== undefined) {
    parts.push(
      parsed.excludeAram === true
        ? "exclude ARAM queues"
        : filters === null
          ? "clear queue filters (notify all queues)"
          : `filter queues to ${describeSubscriptionFilters(filters)}`,
    );
  }
  const targetLabel =
    aliases === "all"
      ? `${matchedCount.toString()} feed${matchedCount === 1 ? "" : "s"}`
      : aliases.join(", ");
  return `Update ${targetLabel} in ${guildName}: ${parts.join(" and ")}.`;
}

async function validateMatchingSubscriptions(
  context: CreationToolContext,
  input: {
    parsed: ParsedSubscriptionUpdate;
    aliases: "all" | string[];
    filters: SubscriptionFilterSpec | null | undefined;
  },
): Promise<
  | { readonly kind: "ok"; readonly matchedCount: number }
  | { readonly kind: "refused"; readonly result: CreationPrepareResult }
> {
  const { parsed, aliases, filters } = input;
  const matched = await context.db.subscription.findMany({
    where: {
      serverId: parsed.guildId,
      ...(parsed.fromChannelId === undefined
        ? {}
        : { channelId: parsed.fromChannelId }),
      ...(aliases === "all" ? {} : { player: { alias: { in: aliases } } }),
    },
    select: { channelId: true },
  });
  if (matched.length === 0) {
    return {
      kind: "refused",
      result: creationRefusal(
        "invalid",
        "No matching player feeds were found in this server. Use get_server_setup to check active feeds and channels.",
      ),
    };
  }
  if (
    filters === undefined &&
    parsed.toChannelId !== undefined &&
    matched.every((sub) => sub.channelId === parsed.toChannelId)
  ) {
    return {
      kind: "refused",
      result: creationRefusal(
        "invalid",
        "Every matching feed is already posting in that channel.",
      ),
    };
  }
  return { kind: "ok", matchedCount: matched.length };
}

/**
 * Prepare a subscription update (moving feeds between channels and/or updating
 * queue filters) for a human to confirm.
 *
 * Mirrors `prepareReportUpdate`: permissions, target channel postability, and
 * matching tracked players/feeds are checked here so invalid requests stay a
 * conversation, and the confirm path re-runs every authorization and channel
 * check from scratch.
 */
export async function prepareSubscriptionUpdate(
  context: CreationToolContext,
  raw: unknown,
): Promise<CreationPrepareResult> {
  const parsed = PrepareSubscriptionUpdateToolInputSchema.parse(raw);
  const lookup = await lookupGuildAccess(context, parsed.guildId);
  if (lookup.kind === "refused") return lookup.result;
  if (!lookup.guild.permissions.canAny(P("subscriptions", "update"))) {
    return creationRefusal(
      "forbidden_target",
      `This user cannot update player feeds in ${lookup.guild.name}. Tell them they need the subscriptions:update permission there.`,
    );
  }

  const validated = validateUpdateRequest(parsed);
  if (validated.kind === "refused") return validated.result;
  const { aliases, filters } = validated;

  if (parsed.toChannelId !== undefined) {
    const channelRefusal = await requirePostableChannel(context, {
      guildId: parsed.guildId,
      channelId: parsed.toChannelId,
    });
    if (channelRefusal !== null) return channelRefusal;
  }

  const missingRefusal = await missingAliasRefusal(context, {
    guildId: parsed.guildId,
    guildName: lookup.guild.name,
    aliases,
  });
  if (missingRefusal !== null) return missingRefusal;

  const matched = await validateMatchingSubscriptions(context, {
    parsed,
    aliases,
    filters,
  });
  if (matched.kind === "refused") return matched.result;

  const payload: CreationIntentPayload = {
    kind: "subscription_update",
    guildId: parsed.guildId,
    aliases,
    ...(parsed.fromChannelId === undefined
      ? {}
      : { fromChannelId: parsed.fromChannelId }),
    ...(parsed.toChannelId === undefined
      ? {}
      : { toChannelId: parsed.toChannelId }),
    ...(filters === undefined ? {} : { filters }),
  };

  return await mintCreationIntent(context, {
    payload,
    guildId: parsed.guildId,
    summary: await buildUpdateSummary(context, {
      parsed,
      guildName: lookup.guild.name,
      aliases,
      matchedCount: matched.matchedCount,
      filters,
    }),
    message:
      "Nothing has been changed yet. Tell the user this feed update is waiting for their confirmation and that the card expires in ten minutes.",
  });
}
