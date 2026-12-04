import type { Severity } from "@shepherdjerred/console-ui";

/** A chip's tone: a severity, or `neutral` for a plain category label. */
export type PillTone = "ok" | "warning" | "error" | "info" | "neutral";

/**
 * The `severity` prop of a console-ui `Chip` for a tone. A severity chip
 * colours its text from the shared tokens; a neutral chip is a plain tag.
 */
export function toneProps(tone: PillTone): { readonly severity?: Severity } {
  return tone === "neutral" ? {} : { severity: tone };
}

/** A tone as a severity; `neutral` has none. */
export function pillSeverity(
  tone: PillTone,
): Exclude<PillTone, "neutral"> | undefined {
  return tone === "neutral" ? undefined : tone;
}
