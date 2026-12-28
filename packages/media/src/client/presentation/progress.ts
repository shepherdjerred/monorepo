import type { Availability } from "#shared/contract.ts";
import type { ArrivingFrom } from "#shared/legacy-handover/contract.ts";
import type { MovieImportProgress } from "#shared/visibility/import-progress.ts";
import type { Copy } from "./copy.ts";

export type RequestAiringCopyInput = {
  state: "upcoming" | "monitoring";
  nextAirDate: string | null;
};

function shortDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (y === undefined || m === undefined || d === undefined) return isoDate;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(y === new Date().getUTCFullYear() ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** Distinguishes unaired/monitoring items from genuinely missing ("Not found yet") ones. */
export function wantedCopy(
  airing: RequestAiringCopyInput | undefined,
): Copy & { step: number } {
  if (airing === undefined) return IN_FLIGHT_COPY.wanted;
  if (airing.state === "monitoring") {
    return {
      label:
        airing.nextAirDate === null
          ? "Waiting for new episodes"
          : `Next episode ${shortDate(airing.nextAirDate)}`,
      tone: "neutral",
      step: 0,
    };
  }
  return {
    label:
      airing.nextAirDate === null
        ? "Upcoming"
        : `Releases ${shortDate(airing.nextAirDate)}`,
    tone: "neutral",
    step: 0,
  };
}

/**
 * How far along something a person asked for is, where the reader is
 * following its progress: each step it passes on its way into the library,
 * in order. `step` ranks them, so the one furthest along can be picked out.
 *
 * A state that is not on the way in has no step: the thing is there
 * already, or it has left.
 */
export const IN_FLIGHT_COPY = {
  wanted: { label: "Not found yet", tone: "neutral", step: 0 },
  searching: { label: "Looking for it", tone: "progress", step: 1 },
  downloading: { label: "Downloading", tone: "progress", step: 2 },
  validating: { label: "Checking the download", tone: "progress", step: 3 },
  importing: { label: "Adding it to the library", tone: "progress", step: 4 },
  available: null,
  quarantined: null,
  removed: null,
} as const satisfies Record<Availability, (Copy & { step: number }) | null>;

/** Someone already asked for it in Seerr; Media takes over once it is here. */
export function arrivingCopy(app: ArrivingFrom): Copy & { step: number } {
  return { label: `On its way through ${app}`, tone: "progress", step: 1 };
}

export const IMPORT_PROGRESS_COPY = {
  checking: IN_FLIGHT_COPY.validating,
  importing: IN_FLIGHT_COPY.importing,
  blocked: { label: "Import blocked", tone: "warn", step: 5 },
} as const satisfies Record<
  MovieImportProgress["state"],
  Copy & { step: number }
>;

export const IMPORT_BLOCK_REASON = {
  staging_conflict: "A staging file needs recovery.",
  catalog_verification:
    "The movie’s catalog details changed. Media will check again.",
  plex_verification: "Plex verification needs attention.",
  processing_window_expired: "The import ran out of time to finish.",
  request_verification: "Media needs to verify the original request again.",
  other: "Media needs to reconcile this import.",
} satisfies Record<
  Extract<MovieImportProgress, { state: "blocked" }>["reason"],
  string
>;
