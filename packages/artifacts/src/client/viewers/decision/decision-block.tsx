import { AlertTriangleIcon } from "lucide-react";
import { useEffect, useId, useMemo } from "react";
import type { ViewerStateBridge } from "#client/viewers/types.ts";
import { DecisionFieldRow } from "./decision-fields.tsx";
import { parseDecisionBlock } from "./decision-parser.ts";

function DecisionHeader({
  title,
  description,
}: {
  readonly title: string | undefined;
  readonly description: string | undefined;
}): React.JSX.Element | null {
  if (title === undefined && description === undefined) return null;
  return (
    <header className="ar-decision-head">
      {title === undefined ? null : (
        <h3 className="ar-decision-title">{title}</h3>
      )}
      {description === undefined ? null : (
        <p className="ar-decision-desc">{description}</p>
      )}
    </header>
  );
}

/**
 * Renders a fenced ```` ```decision ```` block inside Markdown documents as
 * native interactive form controls backed by the artifact's persisted state.
 */
export function DecisionBlock({
  code,
  state,
  commentMode,
  deltaFlash = false,
}: {
  readonly code: string;
  readonly state: ViewerStateBridge | null;
  readonly commentMode: boolean;
  readonly deltaFlash?: boolean;
}): React.JSX.Element {
  const idPrefix = useId();
  const parsed = useMemo(() => parseDecisionBlock(code), [code]);
  const onInteractive = state?.onInteractive;

  useEffect(() => {
    if (parsed.ok) onInteractive?.();
  }, [parsed.ok, onInteractive]);

  const flashClass = deltaFlash ? " ar-md-delta-flash" : "";
  const flashAttr = deltaFlash ? "true" : undefined;

  if (!parsed.ok) {
    return (
      <div
        className={`ar-md-mermaid-error${flashClass}`}
        data-testid="decision-block-error"
        data-delta-flash={flashAttr}
      >
        <div className="ar-md-mermaid-error-head">
          <AlertTriangleIcon aria-hidden="true" size={16} />
          <span>Invalid decision block: {parsed.error}</span>
        </div>
      </div>
    );
  }

  const { spec } = parsed;
  const disabled = commentMode || state === null;
  const data = state?.data ?? {};

  return (
    <section
      className={`ar-decision-card${flashClass}`}
      aria-label={spec.title ?? "Decision form"}
      data-testid="decision-block"
      data-delta-flash={flashAttr}
    >
      <DecisionHeader title={spec.title} description={spec.description} />
      <div className="ar-decision-fields">
        {spec.fields.map((field) => (
          <DecisionFieldRow
            key={field.name}
            field={field}
            fieldId={`${idPrefix}-${field.name}`}
            raw={data[field.name]}
            disabled={disabled}
            onCommit={(next) => {
              state?.onPatch("patch", { [field.name]: next });
            }}
          />
        ))}
      </div>
    </section>
  );
}
