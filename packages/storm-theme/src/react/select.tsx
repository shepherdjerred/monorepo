import { useId, type ReactNode } from "react";

export type SelectOption<Value extends string = string> = {
  readonly value: Value;
  /** Text, because browsers without styled selects show only text. */
  readonly label: string;
  /** Muted text after the label, shown in the open list only. */
  readonly detail?: string;
  /** Decorative. */
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
};

export type SelectGroup<Value extends string = string> = {
  readonly label: string;
  readonly options: readonly SelectOption<Value>[];
};

export type SelectProps<Value extends string = string> = {
  readonly label: string;
  /** Keeps the label for screen readers only. */
  readonly hideLabel?: boolean;
  /** Must be the value of one of the options. */
  readonly value: NoInfer<Value>;
  readonly options: readonly (SelectOption<Value> | SelectGroup<Value>)[];
  readonly onChange: (value: Value) => void;
  readonly name?: string;
  readonly disabled?: boolean;
  /** The ID of text that explains the choice, for assistive technology. */
  readonly describedBy?: string;
  /** Any CSS width. Defaults to the chosen option's, at least 150px. */
  readonly width?: string;
};

function Face({ label, icon }: SelectOption): ReactNode {
  return (
    <>
      {icon === undefined ? null : (
        <span className="stormIcon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="stormSelectText">{label}</span>
    </>
  );
}

function renderOption(option: SelectOption): ReactNode {
  return (
    <option
      key={option.value}
      value={option.value}
      disabled={option.disabled === true}
    >
      <Face {...option} />
      {option.detail === undefined ? null : (
        <span className="stormSelectDetail"> {option.detail}</span>
      )}
    </option>
  );
}

export function Select<const Value extends string>({
  label,
  hideLabel = false,
  value,
  options,
  onChange,
  name,
  disabled = false,
  describedBy,
  width,
}: SelectProps<Value>): ReactNode {
  const id = useId();
  const all = options.flatMap((entry) =>
    "options" in entry ? entry.options : [entry],
  );
  const chosen = all.find((option) => option.value === value);
  if (chosen === undefined)
    throw new Error(`Select "${label}" has no option "${value}"`);
  return (
    <div className="stormSelect">
      <label
        htmlFor={id}
        className={hideLabel ? "stormVisuallyHidden" : undefined}
      >
        {label}
      </label>
      <select
        id={id}
        name={name}
        value={value}
        disabled={disabled}
        aria-describedby={describedBy}
        style={{ width }}
        onChange={(event) => {
          const next = all.find(
            (option) => option.value === event.currentTarget.value,
          );
          if (next !== undefined) onChange(next.value);
        }}
      >
        {/* The closed control where styled selects work; ignored elsewhere.
            React renders it, because <selectedcontent> keeps a stale copy when
            an option's label or icon changes. */}
        <button type="button">
          <Face {...chosen} />
        </button>
        {options.map((entry) =>
          "options" in entry ? (
            <optgroup key={entry.label} label={entry.label}>
              {entry.options.map((option) => renderOption(option))}
            </optgroup>
          ) : (
            renderOption(entry)
          ),
        )}
      </select>
    </div>
  );
}
