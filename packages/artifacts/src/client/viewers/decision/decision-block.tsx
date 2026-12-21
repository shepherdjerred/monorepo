import { AlertTriangleIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { StateJsonValue } from "#shared/state.ts";
import { parseDecisionBlock, type DecisionField } from "./decision-parser.ts";
import type { ViewerStateBridge } from "#client/viewers/types.ts";

const TEXT_DEBOUNCE_MS = 300;

function readString(
  raw: StateJsonValue | undefined,
  fallback: DecisionField["defaultValue"],
): string {
  if (typeof raw === "string") return raw;
  if (typeof raw === "number") return String(raw);
  if (typeof fallback === "string") return fallback;
  if (typeof fallback === "number") return String(fallback);
  return "";
}

function readStringArray(
  raw: StateJsonValue | undefined,
  fallback: DecisionField["defaultValue"],
): string[] {
  if (Array.isArray(raw)) {
    return raw.flatMap((item) => (typeof item === "string" ? [item] : []));
  }
  if (Array.isArray(fallback)) {
    return fallback.flatMap((item) => (typeof item === "string" ? [item] : []));
  }
  return [];
}

function readBoolean(
  raw: StateJsonValue | undefined,
  fallback: DecisionField["defaultValue"],
): boolean {
  if (typeof raw === "boolean") return raw;
  return typeof fallback === "boolean" ? fallback : false;
}

function TextDraftField({
  field,
  inputId,
  value,
  disabled,
  onCommit,
}: {
  readonly field: DecisionField;
  readonly inputId: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onCommit: (next: StateJsonValue) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const displayValue = focused ? draft : value;

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  function schedule(nextText: string): void {
    setDraft(nextText);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    const payload = (): StateJsonValue => {
      if (field.type !== "number") return nextText;
      if (nextText.trim() === "") return null;
      const parsed = Number(nextText);
      return Number.isFinite(parsed) ? parsed : nextText;
    };
    if (field.type === "date") {
      onCommit(payload());
      return;
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      onCommit(payload());
    }, TEXT_DEBOUNCE_MS);
  }

  function flush(): void {
    setFocused(false);
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
      const payload: StateJsonValue =
        field.type === "number"
          ? draft.trim() === ""
            ? null
            : Number.isFinite(Number(draft))
              ? Number(draft)
              : draft
          : draft;
      onCommit(payload);
    }
  }

  return (
    <div className="ar-decision-field">
      <label className="ar-decision-label" htmlFor={inputId}>
        {field.label}
      </label>
      {field.hint === undefined ? null : (
        <p className="ar-decision-hint">{field.hint}</p>
      )}
      {field.type === "textarea" ? (
        <textarea
          id={inputId}
          name={field.name}
          className="ar-decision-textarea"
          rows={3}
          disabled={disabled}
          placeholder={field.placeholder}
          value={displayValue}
          onFocus={() => {
            setDraft(value);
            setFocused(true);
          }}
          onBlur={flush}
          onChange={(event) => {
            schedule(event.target.value);
          }}
        />
      ) : (
        <input
          id={inputId}
          name={field.name}
          type={field.type}
          className="ar-decision-input"
          disabled={disabled}
          placeholder={field.placeholder}
          value={displayValue}
          onFocus={() => {
            setDraft(value);
            setFocused(true);
          }}
          onBlur={flush}
          onChange={(event) => {
            schedule(event.target.value);
          }}
        />
      )}
    </div>
  );
}

function ChoiceField({
  field,
  groupName,
  raw,
  disabled,
  onCommit,
}: {
  readonly field: DecisionField;
  readonly groupName: string;
  readonly raw: StateJsonValue | undefined;
  readonly disabled: boolean;
  readonly onCommit: (next: StateJsonValue) => void;
}): React.JSX.Element {
  if (field.type === "select") {
    const selected = readString(raw, field.defaultValue);
    return (
      <div className="ar-decision-field">
        <label className="ar-decision-label" htmlFor={groupName}>
          {field.label}
        </label>
        {field.hint === undefined ? null : (
          <p className="ar-decision-hint">{field.hint}</p>
        )}
        <select
          id={groupName}
          name={field.name}
          className="ar-decision-select"
          disabled={disabled}
          value={selected}
          onChange={(event) => {
            onCommit(event.target.value);
          }}
        >
          <option value="">Choose an option…</option>
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (field.type === "checkbox" && field.options.length === 0) {
    const checked = readBoolean(raw, field.defaultValue);
    return (
      <div className="ar-decision-field">
        <label className="ar-decision-check">
          <input
            type="checkbox"
            name={field.name}
            disabled={disabled}
            checked={checked}
            onChange={(event) => {
              onCommit(event.target.checked);
            }}
          />
          <span>
            <span className="ar-decision-opt-label">{field.label}</span>
            {field.hint === undefined ? null : (
              <span className="ar-decision-opt-desc">{field.hint}</span>
            )}
          </span>
        </label>
      </div>
    );
  }

  if (field.type === "checkbox") {
    const current = readStringArray(raw, field.defaultValue);
    return (
      <fieldset className="ar-decision-field">
        <legend className="ar-decision-label">{field.label}</legend>
        {field.hint === undefined ? null : (
          <p className="ar-decision-hint">{field.hint}</p>
        )}
        <div className="ar-decision-options">
          {field.options.map((option) => {
            const checked = current.includes(option.value);
            return (
              <label key={option.value} className="ar-decision-opt">
                <input
                  type="checkbox"
                  name={field.name}
                  value={option.value}
                  disabled={disabled}
                  checked={checked}
                  onChange={(event) => {
                    const next = event.target.checked
                      ? [...new Set([...current, option.value])]
                      : current.filter((item) => item !== option.value);
                    onCommit(next);
                  }}
                />
                <span>
                  <span className="ar-decision-opt-label">{option.label}</span>
                  {option.description === undefined ? null : (
                    <span className="ar-decision-opt-desc">
                      {option.description}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
    );
  }

  const selected = readString(raw, field.defaultValue);
  return (
    <fieldset className="ar-decision-field">
      <legend className="ar-decision-label">{field.label}</legend>
      {field.hint === undefined ? null : (
        <p className="ar-decision-hint">{field.hint}</p>
      )}
      <div className="ar-decision-options">
        {field.options.map((option) => (
          <label
            key={option.value}
            className="ar-decision-opt"
            data-selected={selected === option.value}
          >
            <input
              type="radio"
              name={groupName}
              value={option.value}
              disabled={disabled}
              checked={selected === option.value}
              onChange={() => {
                onCommit(option.value);
              }}
            />
            <span>
              <span className="ar-decision-opt-label">{option.label}</span>
              {option.description === undefined ? null : (
                <span className="ar-decision-opt-desc">
                  {option.description}
                </span>
              )}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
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

  if (!parsed.ok) {
    return (
      <div
        className={`ar-md-mermaid-error${deltaFlash ? " ar-md-delta-flash" : ""}`}
        data-testid="decision-block-error"
        data-delta-flash={deltaFlash ? "true" : undefined}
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

  function updateField(name: string, value: StateJsonValue): void {
    state?.onPatch("patch", { [name]: value });
  }

  return (
    <section
      className={`ar-decision-card${deltaFlash ? " ar-md-delta-flash" : ""}`}
      aria-label={spec.title ?? "Decision form"}
      data-testid="decision-block"
      data-delta-flash={deltaFlash ? "true" : undefined}
    >
      {spec.title === undefined && spec.description === undefined ? null : (
        <header className="ar-decision-head">
          {spec.title === undefined ? null : (
            <h3 className="ar-decision-title">{spec.title}</h3>
          )}
          {spec.description === undefined ? null : (
            <p className="ar-decision-desc">{spec.description}</p>
          )}
        </header>
      )}
      <div className="ar-decision-fields">
        {spec.fields.map((field) => {
          const raw = data[field.name];
          const fieldId = `${idPrefix}-${field.name}`;
          return field.type === "radio" ||
            field.type === "checkbox" ||
            field.type === "select" ? (
            <ChoiceField
              key={field.name}
              field={field}
              groupName={fieldId}
              raw={raw}
              disabled={disabled}
              onCommit={(next) => {
                updateField(field.name, next);
              }}
            />
          ) : (
            <TextDraftField
              key={field.name}
              field={field}
              inputId={fieldId}
              value={readString(raw, field.defaultValue)}
              disabled={disabled}
              onCommit={(next) => {
                updateField(field.name, next);
              }}
            />
          );
        })}
      </div>
    </section>
  );
}
