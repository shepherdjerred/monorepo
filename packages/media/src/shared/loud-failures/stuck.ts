import { z } from "zod";

/** Why a released title that someone asked for is not on its way after a day. */
export const StuckRequestSchema = z.strictObject({
  reason: z.string(),
  since: z.iso.datetime(),
});
export type StuckRequest = z.infer<typeof StuckRequestSchema>;

const STUCK_REASONS: Readonly<Record<string, string>> = {
  no_acceptable_release: "No download found that fits its quality profile.",
  provider_deferred: "The trackers asked Media to wait.",
  quality_profile_required: "It has no quality profile.",
  acquisition_disabled: "Downloads are switched off.",
  runtime_observe: "Media is paused.",
  legacy_app_arriving: "Sonarr or Radarr has not delivered it.",
  retention_in_progress: "It is being removed.",
  coordinate_unmapped:
    "Its download holds an episode number the catalog does not know.",
  import_stopped: "It was downloaded, and importing it stopped.",
  not_started: "Media has not started looking for it.",
};

/** One sentence, for the person who asked. An unknown reason is still shown. */
export function stuckSentence(reason: string): string {
  return (
    STUCK_REASONS[reason] ??
    `Media could not continue: ${reason.replaceAll("_", " ")}.`
  );
}
