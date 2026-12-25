import { z } from "zod";

export const LegacyHandoverInputSchema = z.strictObject({
  /**
   * Titles to hand over now, such as "sonarr:75", whether or not the handover
   * is switched on for everything.
   */
  titles: z
    .array(z.string().regex(/^(?:sonarr|radarr):\d+$/u))
    .max(1000)
    .default([]),
});
export type LegacyHandoverInput = z.input<typeof LegacyHandoverInputSchema>;

/** What the old app still has to do before Media can take a title over. */
export const LegacyTitleStateSchema = z.enum([
  "arriving",
  "ready",
  "releasing",
  "handed_over",
]);
export type LegacyTitleState = z.infer<typeof LegacyTitleStateSchema>;

/** The app a requested title is still coming in through. */
export const ArrivingFromSchema = z.enum(["Sonarr", "Radarr"]);
export type ArrivingFrom = z.infer<typeof ArrivingFromSchema>;

export type LegacyHandoverReport = {
  titles: {
    id: string;
    title: string;
    state: LegacyTitleState;
    reason: string;
  }[];
  exclusions: { added: number; removed: number };
  errors: { id: string; message: string }[];
};

export type LegacyHandoverActivities = {
  handOverLegacyTitles: (
    input: LegacyHandoverInput,
  ) => Promise<LegacyHandoverReport>;
};
