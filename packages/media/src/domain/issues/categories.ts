export const ISSUE_CATEGORIES = [
  "quality",
  "audio_video_desync",
  "subtitles",
  "stuck_download",
  "wrong_release_or_variant",
  "playback",
  "other",
] as const;

export type IssueCategory = (typeof ISSUE_CATEGORIES)[number];

type IssueCategoryMetadata = {
  readonly label: string;
  readonly description: string;
};

export const ISSUE_CATEGORY_INFO: Readonly<
  Record<IssueCategory, IssueCategoryMetadata>
> = {
  quality: {
    label: "Quality",
    description: "Low resolution, heavy compression, or visual artifacts.",
  },
  audio_video_desync: {
    label: "Audio / video desync",
    description: "Audio drifts out of sync, crackles, or is missing channels.",
  },
  subtitles: {
    label: "Subtitles",
    description: "Missing, out-of-sync, wrong language, or malformed captions.",
  },
  stuck_download: {
    label: "Stuck download",
    description: "Download stalled, stuck validating, or never imported.",
  },
  wrong_release_or_variant: {
    label: "Wrong release / variant",
    description: "Wrong cut, edition, dub/sub language, or mismatched episode.",
  },
  playback: {
    label: "Playback",
    description: "Fails to start, buffers endlessly, or errors in Plex.",
  },
  other: {
    label: "Other",
    description: "Anything else wrong with this title.",
  },
};
