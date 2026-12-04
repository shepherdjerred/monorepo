import {
  isValidElement,
  useCallback,
  useId,
  useState,
  type RefObject,
} from "react";
import { Check } from "lucide-react";
import {
  isComposing,
  SearchField,
  type IconSlot,
} from "@shepherdjerred/console-ui";

export type CommandItem = {
  id: string;
  label: string;
  icon?: IconSlot;
  /** Shown as a check while on; undefined when the item is not a toggle. */
  checked?: boolean;
  /** A muted count at the end, e.g. how many values a field filters on. */
  hint?: string;
};

/** A row's icon in console-ui's menu icon slot. */
function ItemIcon({ icon }: { icon: IconSlot }) {
  if (isValidElement(icon)) {
    return (
      <span className="ui-menu-icon" data-slot="" aria-hidden="true">
        {icon}
      </span>
    );
  }
  const Icon = icon;
  return <Icon className="ui-menu-icon" aria-hidden="true" />;
}

/**
 * A filterable list driven from its search field, in the manner of cmdk:
 * arrows move, Enter chooses, Backspace on an empty query steps back. The
 * field is console-ui's `SearchField` and the rows are its menu rows.
 */
export function CommandList({
  label,
  placeholder,
  items,
  choose,
  back,
  inputRef,
  focusOnMount = false,
}: {
  label: string;
  placeholder: string;
  items: readonly CommandItem[];
  choose: (item: CommandItem) => void;
  back?: () => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Take focus as it replaces another list, e.g. a field's values. */
  focusOnMount?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const needle = query.trim().toLowerCase();
  const shown = items.filter((item) =>
    item.label.toLowerCase().includes(needle),
  );
  const active = Math.min(selected, shown.length - 1);
  const optionId = (index: number) => `${id}-option-${String(index)}`;
  const attach = useCallback(
    (element: HTMLInputElement | null) => {
      if (inputRef !== undefined) {
        inputRef.current = element;
      }
      if (element !== null && focusOnMount) {
        element.focus();
      }
    },
    [inputRef, focusOnMount],
  );
  function move(delta: number) {
    if (shown.length === 0) {
      return;
    }
    const next = (active + delta + shown.length) % shown.length;
    setSelected(next);
    document
      .querySelector(`#${CSS.escape(optionId(next))}`)
      ?.scrollIntoView({ block: "nearest" });
  }
  return (
    <div className="command-list">
      <SearchField
        ref={attach}
        label={label}
        role="combobox"
        aria-label={label}
        aria-expanded="true"
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={
          shown.length === 0 ? undefined : optionId(active)
        }
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(0);
        }}
        onKeyDown={(event) => {
          // An IME uses these keys to pick and confirm its candidates.
          if (isComposing(event.nativeEvent)) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            move(event.key === "ArrowDown" ? 1 : -1);
          }
          const item = shown[active];
          if (item !== undefined && event.key === "Enter") {
            event.preventDefault();
            choose(item);
          }
          if (back !== undefined && query === "" && event.key === "Backspace") {
            event.preventDefault();
            back();
          }
        }}
      />
      <div
        className="command-items"
        role="listbox"
        id={`${id}-list`}
        aria-label={label}
        aria-multiselectable={items.some((item) => item.checked !== undefined)}
      >
        {shown.map((item, index) => (
          <button
            type="button"
            key={item.id}
            role="option"
            tabIndex={-1}
            id={optionId(index)}
            className="ui-menu-item"
            aria-selected={item.checked ?? false}
            data-highlighted={active === index ? "" : undefined}
            onPointerMove={() => {
              setSelected(index);
            }}
            onPointerDown={(event) => {
              // Keep focus in the search field.
              event.preventDefault();
            }}
            onClick={() => {
              choose(item);
            }}
          >
            {item.icon !== undefined && <ItemIcon icon={item.icon} />}
            <span className="ui-menu-text">
              <span className="ui-menu-label-text">{item.label}</span>
            </span>
            {item.hint !== undefined && (
              <span className="ui-count">{item.hint}</span>
            )}
            {item.checked === true && (
              <span className="ui-menu-check">
                <Check aria-hidden="true" />
              </span>
            )}
          </button>
        ))}
      </div>
      {shown.length === 0 && <p className="ui-combobox-empty">No matches</p>}
    </div>
  );
}
