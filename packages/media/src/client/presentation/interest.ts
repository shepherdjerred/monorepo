import type { z } from "zod";
import type {
  InterestStateSchema,
  KeepingPolicySchema,
  RequestInterestCommandSchema,
} from "#shared/household/interests.ts";
import type { LibraryInterestSchema } from "#shared/household/library.ts";
import type { Copy } from "./copy.ts";

/**
 * The reader's own tie to a library title. `none` has no words: a title the
 * reader never asked for says nothing about them.
 */
export const LIBRARY_INTEREST_COPY = {
  following: "You follow this",
  released: "You no longer follow this",
  none: null,
} as const satisfies Record<
  z.infer<typeof LibraryInterestSchema>,
  string | null
>;

/** Where a person's interest in something they asked for stands. */
export const INTEREST_STATE_COPY = {
  following: { label: "Watching", tone: "ok" },
  finished: { label: "Done", tone: "neutral" },
  dropped: { label: "Dropped", tone: "neutral" },
  expired: { label: "Timed out", tone: "neutral" },
} as const satisfies Record<z.infer<typeof InterestStateSchema>, Copy>;

/** How long a request asks for its title to be kept. */
export const REQUEST_KEEPING_COPY = {
  keep: "Permanent",
  temporary: "Temporary",
} as const satisfies Record<z.infer<typeof KeepingPolicySchema>, string>;

// What each interest command's button says is in
// `shared/household/names.ts` (`INTEREST_ACTION_NAMES`), not here: the
// reminder emails name those buttons, so client and server share one table.

/**
 * What a command changed, said back in the words of the button that sent
 * it, where the thing it was about stays on screen afterwards.
 */
export const INTEREST_DONE_COPY = {
  continue: "You are still watching this.",
  finished: "Marked done — Media can clear it when space is needed.",
  drop: "Dropped — Media can clear it when space is needed.",
  keep: "Set to Permanent.",
  temporary: "Set to Temporary.",
  notice_viewed: "You have seen this reminder.",
} as const satisfies Record<
  z.infer<typeof RequestInterestCommandSchema>["action"],
  string
>;
