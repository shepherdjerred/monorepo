import { useId, type ReactNode } from "react";

/** The workbench's bordered block: a title row on the head tint, then content. */
export function Panel({
  title,
  note,
  actions,
  children,
}: {
  readonly title: string;
  /** Muted text after the title: a count, or the days a report covers. */
  readonly note?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  const headingId = useId();
  return (
    <section className="llm-panel" aria-labelledby={headingId}>
      <div className="llm-panel-head">
        <h2 id={headingId}>{title}</h2>
        {note === undefined ? null : (
          <span className="llm-panel-note">{note}</span>
        )}
        {actions === undefined ? null : (
          <div className="llm-panel-actions">{actions}</div>
        )}
      </div>
      {children}
    </section>
  );
}
