import { useId, type ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";

export type RadioCardOption<T extends string> = {
  value: T;
  /** The radio's accessible name. */
  label: ReactNode;
  /** A short second line, read as its description. */
  detail?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
};

export type RadioCardsProps<T extends string> = {
  /** Names the group. Hidden unless `showLegend`. */
  legend: string;
  showLegend?: boolean;
  options: readonly RadioCardOption<T>[];
  /** Nothing is picked while `undefined`. */
  value: T | undefined;
  onValueChange: (value: T) => void;
  /** The form field name; generated when left out. */
  name?: string;
  disabled?: boolean;
  required?: boolean;
  error?: string;
  className?: string;
};

/**
 * One preset from a few, as cards. They are native radio inputs, so arrows move
 * and pick, Tab enters and leaves the group, and forms submit the value.
 */
export function RadioCards<T extends string>({
  legend,
  showLegend = false,
  options,
  value,
  onValueChange,
  name,
  disabled = false,
  required = false,
  error,
  className,
}: RadioCardsProps<T>) {
  const id = useId();
  const groupName = name ?? id;
  const errorId = `${id}-error`;
  return (
    <fieldset
      className={cn("scout-radio-cards", className)}
      disabled={disabled}
      aria-describedby={error === undefined ? undefined : errorId}
    >
      <legend
        className={showLegend ? "scout-radio-cards__legend" : "scout-sr-only"}
      >
        {legend}
      </legend>
      <div className="scout-radio-cards__grid">
        {options.map((option) => {
          const labelId = `${id}-${option.value}-label`;
          const detailId = `${id}-${option.value}-detail`;
          return (
            <label key={option.value} className="scout-radio-card">
              <input
                type="radio"
                className="scout-radio-card__input"
                name={groupName}
                value={option.value}
                checked={option.value === value}
                disabled={option.disabled}
                required={required}
                aria-labelledby={labelId}
                aria-describedby={
                  option.detail === undefined ? undefined : detailId
                }
                onChange={() => {
                  onValueChange(option.value);
                }}
              />
              {option.icon === undefined ? null : (
                <span className="scout-row-icon" aria-hidden="true">
                  {option.icon}
                </span>
              )}
              <span className="scout-radio-card__text">
                <b id={labelId}>{option.label}</b>
                {option.detail === undefined ? null : (
                  <span id={detailId}>{option.detail}</span>
                )}
              </span>
            </label>
          );
        })}
      </div>
      {error === undefined ? null : (
        <p className="scout-radio-cards__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
