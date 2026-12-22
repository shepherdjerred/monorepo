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

export const ISSUE_STATES = [
  "open",
  "acknowledged",
  "triaging",
  "resolved",
  "wont_fix",
] as const;

export type IssueState = (typeof ISSUE_STATES)[number];

export const ISSUE_EVENT_KINDS = [
  "created",
  "state_changed",
  "comment",
  "remediation_triggered",
] as const;

export type IssueEventKind = (typeof ISSUE_EVENT_KINDS)[number];

export type IssueCategoryMetadata = {
  readonly label: string;
  readonly description: string;
  readonly triageHint: string;
};

export const ISSUE_CATEGORY_INFO: Readonly<
  Record<IssueCategory, IssueCategoryMetadata>
> = {
  quality: {
    label: "Quality",
    description: "Low resolution, heavy compression, or visual artifacts.",
    triageHint:
      "Run Interactive Search to grab a higher-tier release and optionally lock upgrades.",
  },
  audio_video_desync: {
    label: "Audio / video desync",
    description: "Audio drifts out of sync, crackles, or is missing channels.",
    triageHint:
      "Inspect published asset stream properties and replace the release via Interactive Search.",
  },
  subtitles: {
    label: "Subtitles",
    description: "Missing, out-of-sync, wrong language, or malformed captions.",
    triageHint:
      "Review installed SubtitleAssets in the snapshot and use Replace subtitle on the title page.",
  },
  stuck_download: {
    label: "Stuck download",
    description: "Download stalled, stuck validating, or never imported.",
    triageHint:
      "Check Active Downloads and torrent peer health; grab an alternate release if stalled.",
  },
  wrong_release_or_variant: {
    label: "Wrong release / variant",
    description: "Wrong cut, edition, dub/sub language, or mismatched episode.",
    triageHint:
      "Verify MediaIntent variant and PlexBinding, then grab the expected release.",
  },
  playback: {
    label: "Playback",
    description: "Fails to start, buffers endlessly, or errors in Plex.",
    triageHint:
      "Verify PlexBinding file path, codec/container properties, and published file health.",
  },
  other: {
    label: "Other",
    description: "Anything else wrong with this title.",
    triageHint:
      "Inspect the captured diagnostic snapshot and reporter note to determine next steps.",
  },
};

export const ISSUE_STATE_LABELS: Readonly<Record<IssueState, string>> = {
  open: "Open",
  acknowledged: "Acknowledged",
  triaging: "Triaging",
  resolved: "Resolved",
  wont_fix: "Won't fix",
};

/**
 * Formal transition graph for `MediaIssue.state`.
 * Self-transitions are explicitly disallowed; terminal states (`resolved`,
 * `wont_fix`) can only transition back to `open` (reopen).
 */
export const ISSUE_TRANSITIONS: Readonly<
  Record<IssueState, readonly IssueState[]>
> = {
  open: ["acknowledged", "triaging", "resolved", "wont_fix"],
  acknowledged: ["triaging", "resolved", "wont_fix", "open"],
  triaging: ["resolved", "wont_fix", "acknowledged"],
  resolved: ["open"],
  wont_fix: ["open"],
};

export class InvalidIssueTransitionError extends Error {
  readonly code = "invalid_issue_transition" as const;

  constructor(
    readonly from: IssueState,
    readonly to: IssueState,
  ) {
    const reason =
      from === to
        ? `Issue is already in state "${from}"`
        : `Cannot transition issue from "${from}" to "${to}"`;
    super(reason);
    this.name = "InvalidIssueTransitionError";
  }
}

export function isTerminalIssueState(state: IssueState): boolean {
  return state === "resolved" || state === "wont_fix";
}

export function isActiveIssueState(state: IssueState): boolean {
  return !isTerminalIssueState(state);
}

export function allowedNextIssueStates(
  state: IssueState,
): readonly IssueState[] {
  return ISSUE_TRANSITIONS[state];
}

export function canTransitionIssueState(
  from: IssueState,
  to: IssueState,
): boolean {
  if (from === to) return false;
  return ISSUE_TRANSITIONS[from].includes(to);
}

export function assertIssueTransition(from: IssueState, to: IssueState): void {
  if (!canTransitionIssueState(from, to)) {
    throw new InvalidIssueTransitionError(from, to);
  }
}

/**
 * A non-owner reporter may only reopen their own terminal (`resolved` or
 * `wont_fix`) issue back to `open`. All other state changes are owner-only.
 */
export function canReporterTransitionIssueState(
  from: IssueState,
  to: IssueState,
): boolean {
  return isTerminalIssueState(from) && to === "open";
}
