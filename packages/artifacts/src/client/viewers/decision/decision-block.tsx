import { AlertTriangleIcon } from "lucide-react";
import { useEffect, useId, useMemo } from "react";
import type { StateJsonValue, StateObject } from "#shared/state.ts";
import type { ViewerStateBridge } from "#client/viewers/types.ts";
import { DecisionFieldRow } from "./decision-fields.tsx";
import { parseDecisionBlock, type DecisionField } from "#shared/decision.ts";

export function buildDecisionDefaults(
  fields: readonly DecisionField[],
): StateObject {
  const entries: [string, StateJsonValue][] = [];
  for (const field of fields) {
    const def = field.defaultValue;
    if (def !== undefined) {
      const value: StateJsonValue = typeof def === "object" ? [...def] : def;
      entries.push([field.name, value]);
    } else if (field.type === "checkbox" && field.options.length === 0) {
      entries.push([field.name, false]);
    }
  }
  return Object.fromEntries(entries);
}

function DecisionHeader({
  title,
  description,
  hasRequired,
}: {
  readonly title: string | undefined;
  readonly description: string | undefined;
  readonly hasRequired: boolean;
}): React.JSX.Element | null {
  if (title === undefined && description === undefined && !hasRequired) {
    return null;
  }
  return (
    <header className="ar-decision-head">
      {title === undefined ? null : (
        <h3 className="ar-decision-title">{title}</h3>
      )}
      {description === undefined ? null : (
        <p className="ar-decision-desc">{description}</p>
      )}
      {hasRequired ? (
        <p className="ar-decision-required-note">
          Fields marked{" "}
          <span className="ar-decision-required" aria-hidden="true">
            *
          </span>{" "}
          are required.
        </p>
      ) : null}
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
  const defaults = useMemo(
    () => (parsed.ok ? buildDecisionDefaults(parsed.spec.fields) : {}),
    [parsed],
  );
  const onInteractive = state?.onInteractive;

  useEffect(() => {
    if (parsed.ok) onInteractive?.({ trusted: true, defaults });
  }, [parsed.ok, onInteractive, defaults]);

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
  const hasRequired = spec.fields.some((field) => field.required === true);
  const disabled = commentMode || state === null;
  const data = state?.data ?? {};

  return (
    <section
      className={`ar-decision-card${flashClass}`}
      aria-label={spec.title ?? "Decision form"}
      data-testid="decision-block"
      data-delta-flash={flashAttr}
    >
      <DecisionHeader
        title={spec.title}
        description={spec.description}
        hasRequired={hasRequired}
      />
      <div className="ar-decision-fields">
        {spec.fields.map((field) => (
          <DecisionFieldRow
            key={field.name}
            field={field}
            fieldId={`${idPrefix}-${field.name}`}
            raw={data[field.name]}
            disabled={disabled}
            onCommit={(next) => {
              state?.onPatch("patch", {
                ...defaults,
                ...data,
                [field.name]: next,
              });
            }}
          />
        ))}
      </div>
    </section>
  );
}
