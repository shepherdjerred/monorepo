import { useId, type ReactNode } from "react";
import { Switch } from "#src/components/forms/switch.tsx";
import { cn } from "#src/lib/cn.ts";

export type SwitchRowProps = {
  /** A `RowIcon` or `PersonInitial`. */
  leading?: ReactNode;
  /** The switch's accessible name. */
  label: ReactNode;
  /** The second line: a fact about the setting, not an explanation. */
  detail?: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Why the change did not stick. Announced when it appears. */
  error?: string;
  className?: string;
};

/** A setting as a row: what it is, and a switch. The words toggle it too. */
export function SwitchRow({
  leading,
  label,
  detail,
  checked,
  onCheckedChange,
  disabled = false,
  error,
  className,
}: SwitchRowProps) {
  const id = useId();
  const detailId = `${id}-detail`;
  const errorId = `${id}-error`;
  const describedBy = [
    ...(detail === undefined ? [] : [detailId]),
    ...(error === undefined ? [] : [errorId]),
  ].join(" ");
  return (
    <div
      className={cn("scout-switch-row", className)}
      data-disabled-row={disabled ? "true" : undefined}
    >
      {leading === undefined ? null : (
        <span className="scout-switch-row__leading">{leading}</span>
      )}
      <span className="scout-switch-row__text">
        <label className="scout-switch-row__label" htmlFor={id}>
          {label}
        </label>
        {detail === undefined ? null : (
          <span className="scout-switch-row__detail" id={detailId}>
            {detail}
          </span>
        )}
        {error === undefined ? null : (
          <span className="scout-switch-row__error" id={errorId} role="alert">
            {error}
          </span>
        )}
      </span>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-describedby={describedBy === "" ? undefined : describedBy}
      />
    </div>
  );
}
