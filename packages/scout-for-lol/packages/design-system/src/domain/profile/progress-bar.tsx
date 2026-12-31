import { useId, type ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";

export type ProgressBarProps = {
  /** What is being counted; the bar's accessible name. */
  label: string;
  /** Keeps the label for assistive technology, when the words are nearby. */
  labelHidden?: boolean;
  value: number;
  max: number;
  /** The figure in words, shown on the right: "61 of 173". */
  valueText?: ReactNode;
  /** The viewer's own progress takes the brand colour. */
  you?: boolean;
  className?: string;
};

/** How far along something is. */
export function ProgressBar({
  label,
  labelHidden = false,
  value,
  max,
  valueText,
  you = false,
  className,
}: ProgressBarProps) {
  if (!(max > 0 && value >= 0)) {
    throw new Error(
      `ProgressBar needs 0 <= value and max > 0, got ${String(value)}/${String(max)}`,
    );
  }
  const id = useId();
  const valueId = `${id}-value`;
  const labelId = `${id}-label`;
  return (
    <div
      className={cn("scout-progress", className)}
      data-you={you ? "true" : undefined}
    >
      <label
        className={labelHidden ? "scout-sr-only" : "scout-progress__label"}
        htmlFor={id}
        id={labelId}
      >
        {label}
      </label>
      {valueText === undefined ? null : (
        <span className="scout-progress__value" id={valueId}>
          {valueText}
        </span>
      )}
      <progress
        id={id}
        className="scout-progress__bar"
        value={Math.min(value, max)}
        max={max}
        aria-labelledby={labelId}
        aria-describedby={valueText === undefined ? undefined : valueId}
      />
    </div>
  );
}
