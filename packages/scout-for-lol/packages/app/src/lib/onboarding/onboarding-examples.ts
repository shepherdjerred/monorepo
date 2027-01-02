import { COMPETITION_KIND_LABELS } from "#src/lib/competitions/new-competition.ts";
import { SERVER_PRESETS } from "#src/lib/reports/report-choices.ts";

/**
 * Concrete starters shown on the "Report or competition?" page. A report
 * example is one of the ready-made reports; a competition example names a
 * kind, which the builder opens on.
 */
export type ReportExample = {
  id: string;
  label: string;
};

export type CompetitionExample = {
  id: string;
  label: string;
};

export const REPORT_EXAMPLES: ReportExample[] = SERVER_PRESETS.map(
  (preset) => ({ id: preset.id, label: preset.title }),
);

/** The kinds of competition the onboarding choice page offers, in order. */
const ONBOARDING_COMPETITION_KINDS = ["climb", "wins", "one-champion"] as const;

export const COMPETITION_EXAMPLES: CompetitionExample[] =
  ONBOARDING_COMPETITION_KINDS.map((id) => ({
    id,
    label: COMPETITION_KIND_LABELS[id].label,
  }));
