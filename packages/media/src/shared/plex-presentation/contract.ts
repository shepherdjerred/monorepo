/** Only aggregate evidence enters Temporal history. No library IDs, titles or artwork. */
export type CollectionComparison = {
  section: "movie" | "show";
  collection: string;
  state:
    | "matched"
    | "different"
    | "protected"
    | "source-unavailable"
    | "updated";
  additions: number;
  removals: number;
  unresolved: number;
};

export type PosterOutcome =
  | "unchanged"
  | "wouldUpdate"
  | "updated"
  | "legacyOverlay"
  | "manual"
  | "unavailable";

export type PlexPresentationReport = {
  mode: "compare" | "apply";
  collections: CollectionComparison[];
  posters: Record<PosterOutcome, number>;
};

export type PlexPresentationActivities = {
  compareMediaPlexPresentation: () => Promise<PlexPresentationReport>;
  syncMediaPlexPresentation: () => Promise<PlexPresentationReport>;
};

export const PRESENTATION_SCHEDULE_ID = "media-plex-presentation";
export const PRESENTATION_SYNC_WORKFLOW = "syncMediaPlexPresentationWorkflow";
