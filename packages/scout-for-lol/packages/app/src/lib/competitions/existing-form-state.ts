/** A saved competition, read back into the edit form's fields. */
import type {
  CompetitionCriteria,
  CompetitionGameVariant,
  CompetitionVisibility,
  DiscordChannelId,
} from "@scout-for-lol/data";
import type { FormState } from "#src/lib/competitions/competition-form-defaults.ts";
import { calendarDateInTimezone } from "#src/lib/competitions/competition-time.ts";

export function existingToFormState(existing: {
  title: string;
  description: string;
  channelId: DiscordChannelId;
  visibility: CompetitionVisibility;
  maxParticipants: number;
  seasonId: string | null;
  startDate: Date | string | null;
  endDate: Date | string | null;
  criteria: CompetitionCriteria;
  analysisTimezone: string;
  gameVariant: CompetitionGameVariant;
}): FormState {
  return {
    title: existing.title,
    description: existing.description,
    channelId: existing.channelId,
    visibility: existing.visibility,
    maxParticipants: existing.maxParticipants.toString(),
    analysisTimezone: existing.analysisTimezone,
    gameVariant: existing.gameVariant,
    dates:
      existing.seasonId === null
        ? {
            mode: "FIXED_DATES",
            startDate:
              existing.startDate === null
                ? ""
                : calendarDateInTimezone(
                    new Date(existing.startDate),
                    existing.analysisTimezone,
                  ),
            endDate:
              existing.endDate === null
                ? ""
                : calendarDateInTimezone(
                    new Date(existing.endDate),
                    existing.analysisTimezone,
                  ),
            seasonId: "",
          }
        : {
            mode: "SEASON",
            startDate: "",
            endDate: "",
            seasonId: existing.seasonId,
          },
    criteria: criteriaToState(existing.criteria),
  };
}

function criteriaToState(criteria: CompetitionCriteria): FormState["criteria"] {
  return {
    criteriaType: criteria.type,
    queues: criteria.queues,
    aggregation:
      criteria.type === "HIGHEST_RANK" || criteria.type === "MOST_RANK_CLIMB"
        ? criteria.aggregation
        : "MAX",
    championId:
      criteria.type === "MOST_WINS_CHAMPION"
        ? criteria.championId.toString()
        : "",
    minGames:
      criteria.type === "HIGHEST_WIN_RATE"
        ? criteria.minGames.toString()
        : "10",
  };
}
