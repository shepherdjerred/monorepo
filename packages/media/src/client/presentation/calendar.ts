import type { z } from "zod";
import type { Availability } from "#shared/contract.ts";
import type { CalendarReleaseKindSchema } from "#shared/household/calendar.ts";
import type { Copy } from "./copy.ts";

type ReleaseKind = z.infer<typeof CalendarReleaseKindSchema>;

/**
 * What kind of release a calendar date is: the words beside one release,
 * the compact pill badge, and the words for that kind in filters.
 */
export const RELEASE_KIND_COPY = {
  episode: { label: "New episode", pill: "Episode", filter: "Episodes" },
  binge_drop: {
    label: "Season drop",
    pill: "Season Drop",
    filter: "Season drops",
  },
  theatrical: {
    label: "In cinemas",
    pill: "Theatrical",
    filter: "In cinemas",
  },
  digital: {
    label: "Digital release",
    pill: "Digital",
    filter: "Digital releases",
  },
  physical: {
    label: "Disc release",
    pill: "Disc",
    filter: "Disc releases",
  },
} as const satisfies Record<
  ReleaseKind,
  { label: string; pill: string; filter: string }
>;

/** Status badge copy on calendar rows. */
export const CALENDAR_STATUS_COPY = {
  wanted: { label: "Monitoring", tone: "neutral" },
  searching: { label: "Requested", tone: "progress" },
  downloading: { label: "Downloading", tone: "progress" },
  validating: { label: "Downloading", tone: "progress" },
  importing: { label: "Downloading", tone: "progress" },
  available: { label: "In library", tone: "ok" },
  quarantined: { label: "Removed, can be restored", tone: "warn" },
  removed: { label: "Removed", tone: "danger" },
} as const satisfies Record<Availability, Copy>;
