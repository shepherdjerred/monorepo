import type { Figure } from "@shepherdjerred/console-ui";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import type { ReactNode } from "react";

const PLAIN: ReadonlySet<Severity> = new Set(["ok", "info"]);

/**
 * A figure for a reading with a severity. `FigureStrip` draws the glyph and a
 * screen-reader word for warning, error and unknown; `ok` and `info` stay
 * plain, as Hub's figures always have.
 */
export function severeFigure(
  label: string,
  value: ReactNode,
  severity: Severity,
  extra: Pick<Figure, "hint" | "href"> = {},
): Figure {
  return PLAIN.has(severity)
    ? { label, value, ...extra }
    : { label, value, severity, ...extra };
}

/** A platform figure: label, value, a muted line of context and its severity. */
export function kpiFigure(
  label: string,
  value: ReactNode,
  hint: string,
  severity: Severity = "ok",
): Figure {
  return severeFigure(label, value, severity, { hint });
}
