import { useEffect, useRef, useState, type ReactNode } from "react";
import { withCurrent, type FilterOption } from "./filter-options.ts";
import "@shepherdjerred/streambot/web/client/styles/browse.css";

/** The row of filters above a list. */
export function FilterBar(props: { label: string; children: ReactNode }) {
  return (
    <div className="filter-bar" role="group" aria-label={props.label}>
      {props.children}
    </div>
  );
}

/** How long typing pauses before an automatic filter applies. */
export const AUTO_FILTER_DELAY_MS = 250;

export type ApplyOptions = { readonly replace: boolean };

/**
 * A text filter; `value` is what the address holds now. Enter applies it at once. With `auto`, it
 * also applies when typing pauses: the first change of a burst adds a history entry and later
 * ones replace it, so Back leaves the filter instead of stepping through every keystroke.
 */
export function TextFilter(props: {
  label: string;
  placeholder: string;
  value: string;
  auto?: boolean;
  onApply: (value: string, options: ApplyOptions) => void;
}) {
  const { value, onApply } = props;
  const auto = props.auto === true;
  const [draftState, setDraftState] = useState<{
    readonly text: string;
    readonly baseValue: string;
  } | null>(null);
  // When the address changes elsewhere (Back, a link), follow it unless the draft already means it.
  const draft =
    draftState !== null &&
    (draftState.baseValue === value || draftState.text.trim() === value)
      ? draftState.text
      : value;
  const typing = useRef(false);
  // The latest callback, so a parent re-render (room updates arrive often) never restarts the wait.
  const apply = useRef(onApply);
  useEffect(() => {
    apply.current = onApply;
  }, [onApply]);
  useEffect(() => {
    const wanted = draft.trim();
    if (!auto || wanted === value) return;
    const timer = setTimeout(() => {
      apply.current(wanted, { replace: typing.current });
      typing.current = true;
    }, AUTO_FILTER_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [auto, draft, value]);
  return (
    <form
      className="filter-text"
      role={auto ? "search" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        typing.current = false;
        if (draft.trim() !== value) onApply(draft.trim(), { replace: false });
      }}
    >
      <label className="filter-field">
        {props.label}
        <input
          type="search"
          name="q"
          maxLength={300}
          placeholder={props.placeholder}
          value={draft}
          onChange={(event) => {
            setDraftState({ text: event.target.value, baseValue: value });
          }}
          onBlur={() => {
            typing.current = false;
          }}
        />
      </label>
      {!auto && (
        <button type="submit" className="btn">
          Filter
        </button>
      )}
    </form>
  );
}

export function SelectFilter(props: {
  label: string;
  value: string;
  options: readonly FilterOption[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="filter-field">
      {props.label}
      <select
        value={props.value}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      >
        {withCurrent(props.options, props.value).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
