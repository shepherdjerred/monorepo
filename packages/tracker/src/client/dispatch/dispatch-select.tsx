import { createElement } from "react";

export type DispatchSelectOption = {
  readonly value: string;
  readonly label: string;
  readonly icon: string;
  readonly iconTone?: string;
  readonly meta?: string;
  readonly disabled?: boolean;
};

type Props = {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly value: string;
  readonly options: readonly DispatchSelectOption[];
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
};

/**
 * Native customizable `<select>` using `appearance: base-select` and
 * `<button><selectedcontent></selectedcontent></button>`. Degrades gracefully
 * to a standard OS `<select>` in browsers without `base-select` support.
 */
export function DispatchSelect({
  id,
  name,
  label,
  value,
  options,
  disabled = false,
  onChange,
}: Props) {
  return (
    <div className="dispatch-field">
      <label className="dispatch-field-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        name={name}
        className="dispatch-select"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <button type="button" className="dispatch-select-trigger">
          {createElement("selectedcontent", {
            className: "dispatch-select-content",
          })}
        </button>
        {options.map((option) => (
          <option
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className="dispatch-select-option"
          >
            <span
              className={`dispatch-opt-icon ${option.iconTone ?? ""}`.trim()}
              data-glyph={option.icon}
              aria-hidden="true"
            />
            <span className="dispatch-opt-row">
              <span className="dispatch-opt-name">{option.label}</span>
              {option.meta !== undefined && (
                <>
                  <span className="sr-only"> — </span>
                  <span className="dispatch-opt-meta">{option.meta}</span>
                </>
              )}
            </span>
          </option>
        ))}
      </select>
    </div>
  );
}
