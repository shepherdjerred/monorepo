import { useEffect, useRef, useState } from "react";
import type { StateJsonValue } from "#shared/state.ts";
import type { DecisionField } from "./decision-parser.ts";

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
