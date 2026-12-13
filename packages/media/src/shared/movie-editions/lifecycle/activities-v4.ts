import type {
  MovieOperationV4,
  MovieAttemptOperationV4,
  MovieDecisionOperationV4,
  MovieReconcileOperationV4,
  MovieProviderSearchProgressV4,
  MovieStagingInputV4,
} from "./automation-v4.ts";
import type {
  MovieSubtitleOperationV4,
  MovieSubtitleInstallV4,
} from "#shared/movie-editions/subtitles-v4.ts";
import type {
  ObserveMoviePlexHintV4,
  ObservePlexHintResult,
} from "#shared/plex-events/contract.ts";
import type { MovieRetentionResultV4 } from "#shared/movie-editions/retention-v4.ts";
import type { MovieRemovalCompletionV4 } from "#shared/movie-editions/removal-v4.ts";
export type MovieWatchActivitiesV4 = {
  observeMoviePlexHintV4: (
    input: ObserveMoviePlexHintV4,
  ) => Promise<ObservePlexHintResult>;
};

/** Scoped IDs only; private releases, file plans and credentials stay in Activities. */
export type MovieNetworkActivitiesV4 = {
  publishMovieWithRollbackV4: (input: MovieAttemptOperationV4) => Promise<{
    status: "available" | "waiting" | "blocked" | "obsolete";
    reason: string | null;
  }>;
  verifyRolledBackMoviePlexV4: (input: MovieAttemptOperationV4) => Promise<{
    status: "available" | "waiting" | "blocked" | "obsolete";
    reason: string | null;
  }>;
  completeMovieRemovalV4: (input: MovieRemovalCompletionV4) => Promise<{
    status: "completed" | "obsolete";
    reason: string | null;
  }>;
  finalizeMovieRestorationV4: (input: MovieOperationV4) => Promise<void>;
  publishRestoredMovieToPlexV4: (input: MovieOperationV4) => Promise<{
    status: "available" | "waiting" | "blocked" | "obsolete";
    reason: string | null;
  }>;
  evaluateMovieRetentionV4: (
    input: MovieOperationV4,
  ) => Promise<MovieRetentionResultV4>;
  findMovieSubtitlesV4: (input: MovieSubtitleOperationV4) => Promise<{
    status: "found" | "waiting" | "blocked" | "obsolete";
    subtitleId: string | null;
    reason: string | null;
    /** Only when no capable subtitle provider could be tried due to local pacing. */
    retryAfterSeconds?: number;
  }>;
  reconcileMovieIntentV4: (input: MovieReconcileOperationV4) => Promise<{
    status: "acquire" | "available" | "waiting" | "blocked" | "obsolete";
    attemptId: string | null;
    reason: string | null;
    /** Present when provider admission or the next paced search page is pending. */
    retryAfterSeconds?: number;
    providerSearchProgress?: MovieProviderSearchProgressV4;
  }>;
  submitMovieTorrentV4: (input: MovieAttemptOperationV4) => Promise<{
    status: "submitted" | "waiting" | "blocked" | "obsolete";
    reason: string | null;
  }>;
  observeMovieAcquisitionV4: (input: MovieAttemptOperationV4) => Promise<{
    status: "ready" | "downloading" | "blocked" | "obsolete";
    reason: string | null;
    upgradeOverlap?: true;
  }>;
  publishMovieToPlexV4: (input: MovieAttemptOperationV4) => Promise<{
    status: "available" | "waiting" | "blocked" | "obsolete";
    reason: string | null;
  }>;
  finalizeMovieAcquisitionV4: (input: MovieAttemptOperationV4) => Promise<void>;
};
export type MovieFileActivitiesV4 = {
  prepareMovieRollbackV4: (input: MovieAttemptOperationV4) => Promise<{
    status: "prepared" | "blocked";
    reason: string | null;
  }>;
  rollbackMoviePublicationV4: (input: MovieAttemptOperationV4) => Promise<{
    status: "physically_rolled_back" | "blocked";
    reason: string | null;
  }>;
  prepareMoviePublicationV4: (input: MovieAttemptOperationV4) => Promise<{
    status: "prepared" | "blocked";
    reason?: string;
  }>;
  restoreMovieFilesV4: (input: MovieOperationV4) => Promise<{
    status: "restored" | "protected";
    reason?: string;
  }>;
  purgeMovieFilesV4: (input: MovieDecisionOperationV4) => Promise<{
    status: "purged" | "protected";
    reason?: string;
  }>;
  quarantineMovieFilesV4: (input: MovieDecisionOperationV4) => Promise<{
    status: "quarantined" | "protected";
    reason?: string;
  }>;
  installMovieSubtitlesV4: (input: MovieSubtitleInstallV4) => Promise<{
    status: "installed" | "blocked";
    reason?: string;
  }>;
  inspectAndStageMovieV4: (
    input: MovieStagingInputV4,
  ) => Promise<
    | { status: "staged"; reason?: string; upgradeOverlap?: true }
    | { status: "blocked"; reason?: string }
  >;
  promoteMovieFilesV4: (input: MovieAttemptOperationV4) => Promise<{
    status: "published" | "blocked";
    reason?: string;
  }>;
};
