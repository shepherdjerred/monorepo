import { ChevronDown, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#src/components/overlays/popover.tsx";
import { cn } from "#src/lib/cn.ts";
import { MultiSelectList } from "./multi-select-list.tsx";
import { toggleValue, type MultiSelectGroup } from "./multi-select-model.ts";

export type MultiSelectProps = {
  label: string;
  /** Keeps the label for assistive technology only. */
  labelHidden?: boolean;
  groups: readonly MultiSelectGroup[];
  value: readonly string[];
  onValueChange: (value: string[]) => void;
  /** The closed control with nothing picked: "Pick channels". */
  placeholder: string;
  /**
   * The closed control with picks. Default: the one label, or "4 selected".
   * A custom summary does not name the picks, so their chips always show.
   */
  summary?: (labels: readonly string[]) => string;
  searchPlaceholder?: string;
  emptyText?: string;
  isLoading?: boolean;
  disabled?: boolean;
  error?: string;
  className?: string;
};

function defaultSummary(labels: readonly string[]): string {
  const [first] = labels;
  return first !== undefined && labels.length === 1
    ? first
    : `${String(labels.length)} selected`;
}

/**
 * Several picks from a long, grouped list: a button that opens a searchable
 * tick-box list, and the picks as removable chips under it.
 */
export function MultiSelect({
  label,
  labelHidden = false,
  groups,
  value,
  onValueChange,
  placeholder,
  summary,
  searchPlaceholder = "Search",
  emptyText = "No matches",
  isLoading = false,
  disabled = false,
  error,
  className,
}: MultiSelectProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const chips = useRef<HTMLUListElement>(null);
  const labels = new Map(
    groups.flatMap((group) =>
      group.options.map((option) => [option.value, option.label] as const),
    ),
  );
  // A pick with no option (a deleted channel) still shows, so it can be removed.
  const picked = value.map((entry) => ({
    value: entry,
    label: labels.get(entry) ?? entry,
  }));

  // One pick is already named by the closed control, unless it has no option
  // left to untick.
  function showsChips(entries: readonly string[]): boolean {
    const [first] = entries;
    if (first === undefined) return false;
    if (summary !== undefined || entries.length > 1) return true;
    return !isLoading && !labels.has(first);
  }
  const errorId = `${id}-error`;
  const labelId = `${id}-label`;
  const summaryId = `${id}-summary`;

  function remove(entry: string, index: number): void {
    const rest = value.filter((other) => other !== entry);
    onValueChange(rest);
    // The chip is about to unmount: hand focus to its neighbour, or to the
    // button when the other chips go with it.
    const buttons = chips.current?.querySelectorAll("button");
    const next = showsChips(rest)
      ? (buttons?.[index + 1] ?? buttons?.[index - 1])
      : undefined;
    (next ?? trigger.current)?.focus();
  }

  return (
    <div className={cn("scout-multi-select", className)}>
      <span
        id={labelId}
        className={labelHidden ? "scout-sr-only" : "scout-multi-select__label"}
      >
        {label}
      </span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            ref={trigger}
            type="button"
            className="scout-multi-select__trigger"
            disabled={disabled}
            aria-labelledby={`${labelId} ${summaryId}`}
            aria-describedby={error === undefined ? undefined : errorId}
            data-invalid={error === undefined ? undefined : "true"}
          >
            <span id={summaryId}>
              {picked.length === 0
                ? placeholder
                : (summary ?? defaultSummary)(
                    picked.map((entry) => entry.label),
                  )}
            </span>
            <ChevronDown size={18} aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          className="scout-multi-select__content"
          aria-label={label}
          collisionPadding={8}
          // A dialog's scroll lock listens on the document and would swallow
          // the wheel over this portaled list, so the events stop here.
          onWheel={(event) => {
            event.stopPropagation();
          }}
          onTouchMove={(event) => {
            event.stopPropagation();
          }}
          // The search box is the only tab stop: Tab leaves the picker.
          onKeyDown={(event) => {
            if (event.key !== "Tab") return;
            event.preventDefault();
            setOpen(false);
          }}
        >
          <MultiSelectList
            id={id}
            label={label}
            groups={groups}
            selected={new Set(value)}
            onToggle={(entry) => {
              onValueChange(toggleValue(value, entry));
            }}
            searchPlaceholder={searchPlaceholder}
            emptyText={emptyText}
            isLoading={isLoading}
          />
        </PopoverContent>
      </Popover>
      {showsChips(value) ? (
        <ul
          ref={chips}
          className="scout-multi-select__chips"
          aria-label={`Selected ${label}`}
        >
          {picked.map((entry, index) => (
            <li key={entry.value}>
              <button
                type="button"
                className="scout-multi-select__chip"
                disabled={disabled}
                aria-label={`Remove ${entry.label}`}
                onClick={() => {
                  remove(entry.value, index);
                }}
              >
                <span>{entry.label}</span>
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error === undefined ? null : (
        <p className="scout-multi-select__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
