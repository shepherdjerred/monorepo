import type { ReactElement, ReactNode } from "react";
import {
  plainLink,
  type RenderLinkProps,
} from "@shepherdjerred/console-ui/components/link.tsx";
import {
  SEVERITY_ICON,
  SEVERITY_LABEL,
} from "@shepherdjerred/console-ui/components/status-glyph.tsx";
import type { Severity } from "@shepherdjerred/console-ui/tokens.ts";

export type Figure = {
  readonly label: string;
  readonly value: ReactNode;
  readonly hint?: ReactNode;
  /**
   * Colours the figure. Warning, error and unknown figures also get their
   * glyph, so the meaning never rests on colour alone; the label must still
   * say what the figure measures.
   */
  readonly severity?: Severity;
  /**
   * Makes the whole cell a link to the list it counts (the figure is the
   * link; its cell is the click target).
   */
  readonly href?: string;
};

export type FigureStripProps = {
  readonly figures: readonly Figure[];
  /** Accessible name of the description list, e.g. "Link summary". */
  readonly label?: string;
  /**
   * `row` (default) puts every figure in one row, two a row below the
   * sidebar breakpoint; `wrap` fits as many 168px cells as the width allows.
   */
  readonly layout?: "row" | "wrap";
  /** Renders each linked figure, e.g. `(props) => <Link to={props.href} {...props} />`. */
  readonly renderLink?: (props: RenderLinkProps) => ReactElement;
};

const GLYPH_SEVERITIES: ReadonlySet<Severity> = new Set([
  "warning",
  "error",
  "unknown",
]);

function FigureValue({
  figure,
  renderLink,
}: {
  readonly figure: Figure;
  readonly renderLink: (props: RenderLinkProps) => ReactElement;
}): ReactNode {
  const severity = figure.severity;
  const Icon =
    severity !== undefined && GLYPH_SEVERITIES.has(severity)
      ? SEVERITY_ICON[severity]
      : undefined;
  const content = (
    <>
      {Icon === undefined ? null : (
        <Icon className="ui-glyph-icon" aria-hidden="true" />
      )}
      {figure.value}
      {Icon === undefined || severity === undefined ? null : (
        <span className="ui-sr-only"> {SEVERITY_LABEL[severity]}</span>
      )}
    </>
  );
  return figure.href === undefined ? (
    <span className="ui-strip-figure">{content}</span>
  ) : (
    renderLink({
      href: figure.href,
      className: "ui-strip-figure",
      "aria-current": undefined,
      children: content,
    })
  );
}

/** One row of headline figures separated by hairlines, as a description list. */
export function FigureStrip({
  figures,
  label,
  layout = "row",
  renderLink = plainLink,
}: FigureStripProps): React.JSX.Element {
  return (
    <dl
      className="ui-strip"
      aria-label={label}
      data-layout={layout === "row" ? undefined : layout}
    >
      {figures.map((figure) => (
        <div
          key={figure.label}
          className="ui-strip-cell"
          data-sev={figure.severity}
        >
          <dt className="ui-strip-label">{figure.label}</dt>
          <dd className="ui-strip-value">
            <FigureValue figure={figure} renderLink={renderLink} />
            {figure.hint === undefined ? null : (
              <span className="ui-strip-hint">{figure.hint}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
