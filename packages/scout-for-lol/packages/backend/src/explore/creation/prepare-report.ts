import { P, type CreationIntentPayload } from "@scout-for-lol/data";
import { CronPresets } from "@scout-for-lol/data/model/competitions/competition-cron.ts";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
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
  previewReportLimit,
} from "#src/explore/creation/limits.ts";
import {
  PrepareReportToolInputSchema,
  type CreationPrepareResult,
} from "#src/explore/creation/schemas.ts";

const FRIENDLY_SCHEDULE_LABELS: Readonly<Record<string, string>> = {
  "0 9 * * *": "daily at 9:00 AM",
  "0 12 * * *": "daily at 12:00 PM",
  "0 0 * * *": "daily at midnight",
  "0 9 * * 1": "every Monday at 9:00 AM",
  "0 9 * * 0": "every Sunday at 9:00 AM",
  "0 9 * * 5": "every Friday at 9:00 AM",
  "0 18 * * 5": "every Friday at 6:00 PM",
  "0 9 1 * *": "monthly on the 1st at 9:00 AM",
  "0 0 * * 0": "every Sunday at midnight",
  "0 0 * * 1": "every Monday at midnight",
  "0 0 1 * *": "monthly on the 1st at midnight",
};

function describeSchedule(cronExpression: string): string {
  const friendly = FRIENDLY_SCHEDULE_LABELS[cronExpression.trim()];
  if (friendly !== undefined) return friendly;
  const preset = CronPresets.find(
    (entry) => entry.value === cronExpression.trim(),
  );
  return preset === undefined
    ? "on its configured schedule"
    : preset.label.toLowerCase();
}

/**
 * Prepare a scheduled report for a human to confirm.
 *
 * The ScoutQL is compiled here rather than at confirm time so a query the
 * engine cannot read is a conversation the agent can still fix, instead of a
 * card that fails after the user has already approved it. The confirm path
 * compiles it again anyway — this is a preview, not the gate.
 */
export async function prepareReportCreation(
  context: CreationToolContext,
  raw: unknown,
): Promise<CreationPrepareResult> {
  const parsed = PrepareReportToolInputSchema.parse(raw);
  const lookup = await lookupGuildAccess(context, parsed.guildId);
  if (lookup.kind === "refused") return lookup.result;
  if (!lookup.guild.permissions.canAny(P("reports", "create"))) {
    return creationRefusal(
      "forbidden_target",
      `This user cannot create reports in ${lookup.guild.name}. Tell them they need the reports:create permission there.`,
    );
  }

  const channelRefusal = await requirePostableChannel(context, {
    guildId: parsed.guildId,
    channelId: parsed.channelId,
  });
  if (channelRefusal !== null) return channelRefusal;

  try {
    compileScoutQl(parsed.queryText);
  } catch (error) {
    return creationRefusal(
      "invalid",
      `That ScoutQL does not compile: ${error instanceof Error ? error.message : String(error)}. Fix the query with validate_report_query before preparing the report again.`,
    );
  }

  const limit = await previewReportLimit(context.db, {
    guildId: parsed.guildId,
    ownerId: context.requesterId,
  });
  const atLimit = limitRefusal(limit);
  if (atLimit !== null) return atLimit;

  const payload: CreationIntentPayload = { kind: "report", ...parsed };
  return await mintCreationIntent(context, {
    payload,
    guildId: parsed.guildId,
    summary: `Report "${parsed.title}" in ${lookup.guild.name}, posting to #${await postableChannelName(context, parsed.guildId, parsed.channelId)} ${describeSchedule(parsed.cronExpression)} (${parsed.scheduleTimezone}), ${parsed.isEnabled ? "enabled" : "disabled"}.`,
  });
}
