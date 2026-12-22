import type { z } from "zod";
import type { MediaDetailSchema } from "#shared/api.ts";
import type { Availability, MediaItem } from "#shared/contract.ts";
import { derivedId } from "#testing/fixture-api/support.ts";

type DetailSubtitle = z.input<
  typeof MediaDetailSchema
>["assets"][number]["asset"]["subtitles"][number];

export function fixtureSubtitle(
  item: MediaItem,
  ordinal: number,
  overrides: Partial<DetailSubtitle> = {},
): DetailSubtitle {
  return {
    id: derivedId(20, item.id, ordinal),
    language: "en",
    providerId: "opensubtitles",
    state: "installed",
    qualityStatus: "accepted",
    storageKind: "sidecar",
    accepted: true,
    forced: false,
    hearingImpaired: false,
    ...overrides,
  };
}

/** Newest first: the lifecycle events a title in each state has been through. */
export const EVENT_KINDS: Record<Availability, readonly string[]> = {
  available: [
    "media_upgraded",
    "subtitles_ready",
    "media_available",
    "import_completed",
    "download_started",
    "release_selected",
    "request_created",
  ],
  downloading: [
    "download_started",
    "release_selected",
    "search_completed",
    "request_created",
  ],
  searching: [
    "acquisition_failed",
    "search_completed",
    "search_started",
    "request_created",
  ],
  wanted: ["request_created"],
  validating: [
    "validation_started",
    "download_completed",
    "download_started",
    "request_created",
  ],
  importing: [
    "import_started",
    "download_completed",
    "download_started",
    "request_created",
  ],
  quarantined: [
    "files_quarantined",
    "removal_warning",
    "media_available",
    "request_created",
  ],
  removed: [
    "files_purged",
    "files_quarantined",
    "media_available",
    "request_created",
  ],
};
