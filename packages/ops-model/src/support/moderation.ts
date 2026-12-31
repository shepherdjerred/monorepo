export type SupportContentState =
  | "pending"
  | "flagged"
  | "cleared"
  | "unavailable";

export type ScoutImageReviewState = SupportContentState | "archive-unavailable";
