import {
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cn } from "#src/lib/cn.ts";
import { Input } from "./field.tsx";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "#src/components/overlays/popover.tsx";

export type ComboboxProps<T> = {
  value: string;
  onValueChange: (value: string) => void;
  items: T[];
  isLoading: boolean;
  getKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  onSelect: (item: T) => void;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  id?: string | undefined;
  maxLength?: number | undefined;
  name?: string | undefined;
  required?: boolean | undefined;
  ariaInvalid?: boolean | undefined;
  ariaDescribedBy?: string | undefined;
  openOnEmptyQuery?: boolean | undefined;
  onBlur?: (() => void) | undefined;
};

export function Combobox<T>(props: ComboboxProps<T>) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const showPopover =
    open &&
    (props.value.trim().length > 0 || props.openOnEmptyQuery === true) &&
    (props.isLoading || props.items.length > 0);
  // Reset the highlighted row when the item list changes contents without
  // changing length, without depending on `props.items` identity directly: a
  // caller that rebuilds its array every render would otherwise have the
  // highlighted row snap back to the first result on every parent render.
  // Memoizing keeps that guarantee while sparing callers who pass stable
  // `items`/`getKey` an O(n) join per render — the timezone picker hands over
  // the whole IANA catalog at rest.
  const { items, getKey } = props;
  const signature = useMemo(
    () => items.map((item) => getKey(item)).join(" "),
    [items, getKey],
  );
  const defaultActiveIndex = showPopover && props.items.length > 0 ? 0 : -1;
  const resetKey = `${String(showPopover)}|${String(props.items.length)}|${signature}`;
  const [activeState, setActiveState] = useState<{
    key: string;
    index: number;
  }>({ key: resetKey, index: defaultActiveIndex });
  const activeIndex =
    activeState.key === resetKey ? activeState.index : defaultActiveIndex;
  const setActiveIndex = (next: number | ((current: number) => number)) => {
    setActiveState((prev) => {
      const current = prev.key === resetKey ? prev.index : defaultActiveIndex;
      const resolved = typeof next === "function" ? next(current) : next;
      return { key: resetKey, index: resolved };
    });
  };
  const activeItem =
    !props.isLoading && activeIndex >= 0 ? props.items[activeIndex] : undefined;
  const optionId = (item: T): string =>
    `${listId}-${encodeURIComponent(props.getKey(item))}`;
  const activeOptionId =
    activeItem === undefined ? undefined : optionId(activeItem);
  useEffect(() => {
    if (activeOptionId === undefined) return;
    document
      .querySelector(`#${CSS.escape(activeOptionId)}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeOptionId]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (!showPopover || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, props.items.length - 1));
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    }
    if (activeItem !== undefined && event.key === "Enter") {
      event.preventDefault();
      props.onSelect(activeItem);
      setOpen(false);
    }
  }

  return (
    <Popover open={showPopover} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Input
          id={props.id}
          maxLength={props.maxLength}
          name={props.name}
          value={props.value}
          disabled={props.disabled}
          required={props.required}
          placeholder={props.placeholder}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showPopover}
          aria-invalid={props.ariaInvalid}
          aria-describedby={props.ariaDescribedBy}
          aria-controls={listId}
          aria-activedescendant={activeOptionId}
          autoComplete="off"
          className={props.className}
          onChange={(event) => {
            props.onValueChange(event.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            setOpen(true);
          }}
          onBlur={props.onBlur}
          onKeyDown={onKeyDown}
        />
      </PopoverAnchor>
      <PopoverContent
        role="region"
        aria-label="Suggestions"
        className="scout-combobox__content"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
        }}
      >
        <div
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          aria-busy={props.isLoading}
          className="scout-combobox__list"
        >
          {props.isLoading && props.items.length === 0 ? (
            <div
              role="option"
              aria-selected={false}
              aria-disabled="true"
              className="scout-muted"
            >
              Searching…
            </div>
          ) : (
            props.items.map((item, index) => (
              <div key={props.getKey(item)} role="presentation">
                <button
                  type="button"
                  id={optionId(item)}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === activeIndex}
                  className={cn("scout-combobox__option")}
                  onMouseEnter={() => {
                    setActiveIndex(index);
                  }}
                  onClick={() => {
                    props.onSelect(item);
                    setOpen(false);
                  }}
                >
                  {props.renderItem(item)}
                </button>
              </div>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
