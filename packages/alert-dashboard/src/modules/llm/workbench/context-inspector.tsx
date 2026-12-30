import { CopyButton, IconButton } from "@shepherdjerred/console-ui";
import { XIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

/** The panel beside the page that describes whatever is selected in it. */
export function ContextInspector({
  kind,
  title,
  copyValue,
  actions,
  onClose,
  children,
}: {
  /** What is selected, e.g. "Session". */
  readonly kind: string;
  readonly title: string;
  /** Value copied by the header CopyButton; defaults to `title`. */
  readonly copyValue?: string | undefined;
  readonly actions?: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const headingId = useId();
  return (
    <aside
      className="llm-inspector"
      aria-labelledby={headingId}
      onKeyDown={(event) => {
        // A dialog opened from here is a React child but not a DOM one.
        const inside =
          event.target instanceof Node &&
          event.currentTarget.contains(event.target);
        if (inside && event.key === "Escape" && !event.defaultPrevented) {
          onClose();
        }
      }}
    >
      <div className="llm-inspector-sticky">
        <div className="llm-inspector-head">
          <span className="llm-inspector-kind">{kind}</span>
          <h2 id={headingId}>{title}</h2>
          <CopyButton
            text={copyValue ?? title}
            label={`Copy ${kind.toLowerCase()} ID`}
            variant="icon"
          />
          {actions}
          <IconButton icon={XIcon} label={`Close ${kind}`} onClick={onClose} />
        </div>
        <div className="llm-inspector-body">{children}</div>
      </div>
    </aside>
  );
}
