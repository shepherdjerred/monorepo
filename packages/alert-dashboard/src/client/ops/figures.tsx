import { SEVERITY_LABEL, type Figure } from "@shepherdjerred/console-ui";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import type { ReactNode } from "react";

const PLAIN: ReadonlySet<Severity> = new Set(["ok", "info"]);

/**
 * A figure whose severity is in words as well as colour: `FigureStrip` draws
 * the glyph for warning, error and unknown, and this adds the word after the
 * value for a screen reader. `ok` and `info` stay plain.
 */
export function severeFigure(
  label: string,
  value: ReactNode,
  severity: Severity,
  extra: Pick<Figure, "hint" | "href"> = {},
): Figure {
  if (PLAIN.has(severity)) {
    return { label, value, ...extra };
  }
  return {
    label,
    value: (
      <>
        {value}
        <span className="ui-sr-only"> {SEVERITY_LABEL[severity]}</span>
      </>
    ),
    severity,
    ...extra,
  };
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
