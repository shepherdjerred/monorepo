/** The competition form's fields and what they start as. */
import { formOptions } from "@tanstack/react-form";
import type { z } from "zod";
import { browserTimezone } from "#src/lib/competitions/competition-time.ts";
import type { CompetitionFormValueSchema } from "#src/lib/form-schemas.ts";

export type FormState = z.input<typeof CompetitionFormValueSchema>;

export const EMPTY_STATE: FormState = {
  title: "",
  description: "",
  channelId: "",
  visibility: "OPEN",
  maxParticipants: "100",
  gameVariant: "MODERN",
  analysisTimezone: browserTimezone(),
  dates: { mode: "FIXED_DATES", startDate: "", endDate: "", seasonId: "" },
  criteria: {
    criteriaType: "MOST_GAMES_PLAYED",
    queues: ["ALL"],
    aggregation: "MAX",
    championId: "",
    minGames: "10",
  },
};

export const competitionFormOptions = formOptions({
  defaultValues: EMPTY_STATE,
});
