import { climbResetNotice } from "@scout-for-lol/data/rank-resets/next-rank-reset.ts";
import {
  P,
  WebCompetitionDatesSchema,
  type CompetitionWrite,
  type CreationIntentPayload,
  type PermissionSet,
} from "@scout-for-lol/data";
import {
  DEFAULT_COMPETITION_CRON,
  DEFAULT_SCHEDULE_TIMEZONE,
} from "@scout-for-lol/data/model/competitions/competition-cron.ts";
import { CompetitionDatesSchema } from "#src/database/competition/competition-dates.ts";
import { validateCompetitionConfiguration } from "#src/database/competition/configuration-validation.ts";
import { refuseUnscorableCompetition } from "#src/lib/competitions/scorable.ts";
import {
  creationRefusal,
  lookupGuildAccess,
  mintCreationIntent,
  postableChannelName,
  requirePostableChannel,
  type CreationToolContext,
} from "#src/explore/creation/context.ts";
import {
  limitRefusal,
  previewCompetitionLimit,
} from "#src/explore/creation/limits.ts";
import {
  PrepareCompetitionToolInputSchema,
  type CreationPrepareResult,
} from "#src/explore/creation/schemas.ts";

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The two sub-permissions `createCompetitionForActor` enforces beyond
 * `competitions:create`, checked here in the same order and on the same
 * conditions so the agent can advise instead of minting a card that the
 * confirm path will refuse.
 */
function subPermissionRefusal(
  permissions: PermissionSet,
  input: CompetitionWrite,
): string | null {
  const enrollsAll =
    input.visibility === "SERVER_WIDE" ||
    input.includeAllTrackedPlayers === true;
  const enrollsSomeone = enrollsAll || input.initialPlayerIds.length > 0;
  if (enrollsSomeone && !permissions.can("competitions", "invite")) {
    return input.visibility === "SERVER_WIDE"
      ? "A server-wide competition enrolls every tracked player, which needs the competitions:invite permission this user does not have. Offer an invite-only competition with includeAllTrackedPlayers: false instead."
      : input.includeAllTrackedPlayers === true
        ? "Enrolling all tracked players needs the competitions:invite permission this user does not have. Offer to create the competition with includeAllTrackedPlayers: false (empty roster) instead."
        : "Choosing initial entrants needs the competitions:invite permission this user does not have. Offer to create the competition with an empty roster.";
  }
  const customizesSchedule =
    input.scheduledUpdates.enabled ||
    input.scheduledUpdates.cronExpression !== DEFAULT_COMPETITION_CRON ||
    input.scheduledUpdates.timezone !== DEFAULT_SCHEDULE_TIMEZONE;
  return customizesSchedule && !permissions.can("competitions", "schedule")
    ? "Configuring leaderboard updates needs the competitions:schedule permission this user does not have. Offer to create the competition with the default schedule."
    : null;
}

/**
 * Prepare a competition for a human to confirm.
 *
 * Dates arrive as ISO strings and are run through the web schema and then
 * `CompetitionDatesSchema`, which is where ordering and the 90-day duration cap
 * live. That check throws at confirm time — after the intent has been claimed —
 * so catching it here is what keeps a bad window a conversation rather than a
 * failed confirmation.
 */
export async function prepareCompetitionCreation(
  context: CreationToolContext,
  raw: unknown,
): Promise<CreationPrepareResult> {
  const parsed = PrepareCompetitionToolInputSchema.parse(raw);
  const lookup = await lookupGuildAccess(context, parsed.guildId);
  if (lookup.kind === "refused") return lookup.result;
  if (!lookup.guild.permissions.canAny(P("competitions", "create"))) {
    return creationRefusal(
      "forbidden_target",
      `This user cannot create competitions in ${lookup.guild.name}. Tell them they need the competitions:create permission there.`,
    );
  }

  const channelRefusal = await requirePostableChannel(context, {
    guildId: parsed.guildId,
    channelId: parsed.channelId,
  });
  if (channelRefusal !== null) return channelRefusal;

  const dates = WebCompetitionDatesSchema.parse(parsed.dates);
  const write: CompetitionWrite = { ...parsed, dates };
  const validatedDates = CompetitionDatesSchema.safeParse(dates);
  if (!validatedDates.success) {
    return creationRefusal(
      "invalid",
      `Those competition dates are not usable: ${failureMessage(validatedDates.error)}. Ask the user for a window that starts before it ends and runs at most 90 days.`,
    );
  }
  try {
    validateCompetitionConfiguration(write.criteria, write.gameVariant);
  } catch (error) {
    return creationRefusal(
      "invalid",
      `That criteria and game variant do not go together: ${failureMessage(error)}.`,
    );
  }

  const unscorable = await refuseUnscorableCompetition({
    guildId: parsed.guildId,
    gameVariant: write.gameVariant,
  });
  if (unscorable !== null) {
    return creationRefusal("invalid", unscorable.message);
  }

  const subPermission = subPermissionRefusal(lookup.guild.permissions, write);
  if (subPermission !== null) {
    return creationRefusal("forbidden_target", subPermission);
  }

  const limit = await previewCompetitionLimit(context.db, {
    guildId: parsed.guildId,
    ownerId: context.requesterId,
  });
  const atLimit = limitRefusal(limit);
  if (atLimit !== null) return atLimit;

  const payload: CreationIntentPayload = {
    kind: "competition",
    guildId: parsed.guildId,
    ...write,
  };
  const rosterNote =
    write.visibility === "SERVER_WIDE" ||
    write.includeAllTrackedPlayers === true
      ? ", enrolling all tracked players"
      : write.initialPlayerIds.length > 0
        ? `, enrolling ${write.initialPlayerIds.length.toString()} selected player(s)`
        : ", starting with an empty roster";
  const resetNotice =
    write.criteria.type === "MOST_RANK_CLIMB" && dates.type === "FIXED_DATES"
      ? climbResetNotice(dates)
      : null;
  return await mintCreationIntent(context, {
    payload,
    guildId: parsed.guildId,
    summary: `${write.visibility === "SERVER_WIDE" ? "Server-wide" : "Invite-only"} competition "${write.title}" in ${lookup.guild.name}, scored by ${describeCriteria(write.criteria.type)}, posting to #${await postableChannelName(context, parsed.guildId, parsed.channelId)}, ${describeWindow(dates)}${rosterNote}.${resetNotice === null ? "" : ` ${resetNotice}`}`,
  });
}

function describeCriteria(type: CompetitionWrite["criteria"]["type"]): string {
  switch (type) {
    case "MOST_GAMES_PLAYED":
      return "most games played";
    case "MOST_WINS_PLAYER":
      return "most wins";
    case "MOST_WINS_CHAMPION":
      return "most wins on a champion";
    case "HIGHEST_WIN_RATE":
      return "highest win rate";
    case "HIGHEST_RANK":
      return "highest rank";
    case "MOST_RANK_CLIMB":
      return "most rank climb";
  }
}

function describeWindow(
  dates: ReturnType<typeof WebCompetitionDatesSchema.parse>,
): string {
  return dates.type === "SEASON"
    ? `following season ${dates.seasonId}`
    : `running ${dates.startDate.toISOString().slice(0, 10)} to ${dates.endDate.toISOString().slice(0, 10)}`;
}
