import { Check, Search } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import {
  filterGroups,
  nextActiveIndex,
  type MultiSelectGroup,
  type MultiSelectOption,
} from "./multi-select-model.ts";

export type MultiSelectListProps = {
  id: string;
  label: string;
  groups: readonly MultiSelectGroup[];
  selected: ReadonlySet<string>;
  onToggle: (value: string) => void;
  searchPlaceholder: string;
  emptyText: string;
  isLoading: boolean;
};

const MOVE_KEYS = [
  "ArrowDown",
  "ArrowUp",
  "Home",
  "End",
  "PageDown",
  "PageUp",
] as const;

function resultText(count: number): string {
  return `${String(count)} ${count === 1 ? "option" : "options"}`;
}

/** The open half of `MultiSelect`: a search box that drives a tick-box list. */
export function MultiSelectList(props: MultiSelectListProps) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const groups = filterGroups(props.groups, query);
  const flat = groups.flatMap((group) => group.options);
  const activeIndex = Math.min(active, flat.length - 1);
  const listId = `${props.id}-list`;
  const optionId = (index: number): string =>
    `${props.id}-option-${String(index)}`;
  const activeId = activeIndex < 0 ? undefined : optionId(activeIndex);

  function toggle(option: MultiSelectOption): void {
    if (option.disabled !== true) props.onToggle(option.value);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    const move = MOVE_KEYS.find((key) => key === event.key);
    if (move !== undefined) {
      // Home and End keep their caret meaning while there is text to edit.
      if (query !== "" && (move === "Home" || move === "End")) return;
      event.preventDefault();
      const next = nextActiveIndex(move, activeIndex, flat.length);
      setActive(next);
      if (next >= 0) {
        list.current
          ?.querySelector(`#${CSS.escape(optionId(next))}`)
          ?.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    if (event.key === "Enter") {
      // Never submit the surrounding form from the search box.
      event.preventDefault();
      const option = flat[activeIndex];
      if (option !== undefined) toggle(option);
    }
  }

  const starts = groups.map((_, index) =>
    groups
      .slice(0, index)
      .reduce((total, group) => total + group.options.length, 0),
  );

  return (
    <>
      <div className="scout-multi-select__search">
        <Search size={16} aria-hidden="true" />
        <input
          type="text"
          role="combobox"
          aria-label={`Search ${props.label}`}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          autoComplete="off"
          spellCheck={false}
          placeholder={props.searchPlaceholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            if (list.current !== null) list.current.scrollTop = 0;
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      <p className="scout-sr-only" role="status">
        {props.isLoading ? "Loading" : resultText(flat.length)}
      </p>
      {props.isLoading || flat.length === 0 ? (
        <p className="scout-multi-select__none">
          {props.isLoading ? "Loading…" : props.emptyText}
        </p>
      ) : null}
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label={props.label}
        aria-multiselectable="true"
        aria-busy={props.isLoading}
        // The search box owns focus; this only keeps the scroller reachable.
        tabIndex={-1}
        className="scout-multi-select__list"
        hidden={props.isLoading || flat.length === 0}
      >
        {groups.map((group, groupIndex) => {
          const headingId = `${props.id}-group-${String(groupIndex)}`;
          const options = group.options.map((option, offset) => {
            const index = (starts[groupIndex] ?? 0) + offset;
            const checked = props.selected.has(option.value);
            return (
              <button
                type="button"
                tabIndex={-1}
                key={option.value}
                id={optionId(index)}
                role="option"
                aria-selected={checked}
                aria-disabled={option.disabled === true ? true : undefined}
                data-active={index === activeIndex ? "true" : undefined}
                className="scout-multi-select__option"
                onPointerMove={() => {
                  setActive(index);
                }}
                // Keeps focus, and so the keyboard, in the search box.
                onPointerDown={(event) => {
                  event.preventDefault();
                }}
                onClick={() => {
                  toggle(option);
                }}
              >
                <span className="scout-multi-select__tick" aria-hidden="true">
                  {checked ? <Check size={14} strokeWidth={3} /> : null}
                </span>
                <span className="scout-multi-select__option-label">
                  {option.label}
                </span>
                {option.meta === undefined ? null : (
                  <span className="scout-multi-select__meta">
                    {option.meta}
                  </span>
                )}
              </button>
            );
          });
          return group.label === undefined ? (
            <div key={headingId} role="presentation">
              {options}
            </div>
          ) : (
            <div key={headingId} role="group" aria-labelledby={headingId}>
              <div
                id={headingId}
                role="presentation"
                className="scout-multi-select__group"
              >
                {group.label}
              </div>
              {options}
            </div>
          );
        })}
      </div>
    </>
  );
}
