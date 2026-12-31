import { useId, type ReactNode } from "react";

export type PanelProps = {
  /** Also names the section for assistive technology. */
  readonly title?: ReactNode;
  /** Short text beside the title. */
  readonly note?: ReactNode;
  /** A link or button at the end of the title row. */
  readonly action?: ReactNode;
  /** `major` is the coloured title bar, `minor` the underlined serif title. */
  readonly variant?: "major" | "minor";
  /** Lets the content reach the panel's edges, for maps, lists and tables. */
  readonly flush?: boolean;
  readonly headingLevel?: 2 | 3;
  /** Anchor for links to this panel. */
  readonly id?: string;
  readonly children: ReactNode;
};

export function Panel({
  title,
  note,
  action,
  variant = "major",
  flush = false,
  headingLevel = 2,
  id,
  children,
}: PanelProps): ReactNode {
  const titleId = useId();
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const titled = title !== undefined;
  return (
    <section
      id={id}
      className="stormPanel"
      data-variant={variant}
      data-flush={flush}
      aria-labelledby={titled ? titleId : undefined}
    >
      {titled ? (
        <div className="stormPanelHeader">
          <Heading id={titleId}>{title}</Heading>
          {note === undefined ? null : (
            <span className="stormPanelNote">{note}</span>
          )}
          {action === undefined ? null : (
            <span className="stormPanelAction">{action}</span>
          )}
        </div>
      ) : null}
      <div className="stormPanelBody">{children}</div>
    </section>
  );
}
