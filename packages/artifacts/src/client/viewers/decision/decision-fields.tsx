import { useEffect, useRef, useState } from "react";
import type { StateJsonValue } from "#shared/state.ts";
import type { DecisionField } from "#shared/decision.ts";

const TEXT_DEBOUNCE_MS = 300;
const CHOICE_TYPES = new Set<DecisionField["type"]>([
  "radio",
  "checkbox",
  "select",
]);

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

function RequiredMark({
  required,
  announce = false,
}: {
  readonly required: boolean | undefined;
  readonly announce?: boolean;
}): React.JSX.Element | null {
  if (required !== true) return null;
  return (
    <>
      <span className="ar-decision-required" aria-hidden="true">
        *
      </span>
      {announce ? <span className="ui-sr-only"> (required)</span> : null}
    </>
  );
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

  function toPayload(text: string): StateJsonValue {
    if (field.type !== "number") return text;
    if (text.trim() === "") return null;
    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : text;
  }

  function schedule(nextText: string): void {
    setDraft(nextText);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    if (field.type === "date") {
      onCommit(toPayload(nextText));
      return;
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      onCommit(toPayload(nextText));
    }, TEXT_DEBOUNCE_MS);
  }

  function flush(): void {
    setFocused(false);
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
      onCommit(toPayload(draft));
    }
  }

  const isRequired = field.required === true;
  const controlProps = {
    id: inputId,
    name: field.name,
    disabled,
    required: isRequired,
    "aria-required": isRequired || undefined,
    placeholder: field.placeholder,
    value: displayValue,
    onFocus: () => {
      setDraft(value);
      setFocused(true);
    },
    onBlur: flush,
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      schedule(event.target.value);
    },
  };

  return (
    <div className="ar-decision-field">
      <label className="ar-decision-label" htmlFor={inputId}>
        {field.label}
        <RequiredMark required={field.required} />
      </label>
      {field.hint === undefined ? null : (
        <p className="ar-decision-hint">{field.hint}</p>
      )}
      {field.type === "textarea" ? (
        <textarea {...controlProps} className="ar-decision-textarea" rows={3} />
      ) : (
        <input
          {...controlProps}
          type={field.type}
          className="ar-decision-input"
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
  const isRequired = field.required === true;

  if (field.type === "select") {
    const selected = readString(raw, field.defaultValue);
    return (
      <div className="ar-decision-field">
        <label className="ar-decision-label" htmlFor={groupName}>
          {field.label}
          <RequiredMark required={field.required} />
        </label>
        {field.hint === undefined ? null : (
          <p className="ar-decision-hint">{field.hint}</p>
        )}
        <select
          id={groupName}
          name={field.name}
          className="ar-decision-select"
          disabled={disabled}
          required={isRequired}
          aria-required={isRequired || undefined}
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
        <label className="ar-decision-check" data-selected={checked}>
          <input
            type="checkbox"
            name={field.name}
            disabled={disabled}
            required={isRequired}
            aria-required={isRequired || undefined}
            checked={checked}
            onChange={(event) => {
              onCommit(event.target.checked);
            }}
          />
          <span>
            <span className="ar-decision-opt-label">
              {field.label}
              <RequiredMark required={field.required} />
            </span>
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
      <fieldset
        className="ar-decision-field"
        data-required={isRequired ? "true" : undefined}
      >
        <legend className="ar-decision-label">
          {field.label}
          <RequiredMark required={field.required} announce />
        </legend>
        {field.hint === undefined ? null : (
          <p className="ar-decision-hint">{field.hint}</p>
        )}
        <div className="ar-decision-options">
          {field.options.map((option) => {
            const checked = current.includes(option.value);
            return (
              <label
                key={option.value}
                className="ar-decision-opt"
                data-selected={checked}
              >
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
    <fieldset
      className="ar-decision-field"
      role="radiogroup"
      aria-required={isRequired || undefined}
      data-required={isRequired ? "true" : undefined}
    >
      <legend className="ar-decision-label">
        {field.label}
        <RequiredMark required={field.required} />
      </legend>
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
              required={isRequired}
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

export function DecisionFieldRow({
  field,
  fieldId,
  raw,
  disabled,
  onCommit,
}: {
  readonly field: DecisionField;
  readonly fieldId: string;
  readonly raw: StateJsonValue | undefined;
  readonly disabled: boolean;
  readonly onCommit: (next: StateJsonValue) => void;
}): React.JSX.Element {
  return CHOICE_TYPES.has(field.type) ? (
    <ChoiceField
      field={field}
      groupName={fieldId}
      raw={raw}
      disabled={disabled}
      onCommit={onCommit}
    />
  ) : (
    <TextDraftField
      field={field}
      inputId={fieldId}
      value={readString(raw, field.defaultValue)}
      disabled={disabled}
      onCommit={onCommit}
    />
  );
}
