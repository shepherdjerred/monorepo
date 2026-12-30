import {
  useCallback,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentPropsWithoutRef,
  type FocusEvent,
  type KeyboardEvent,
  type Ref,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";
import { ENTITY_PREFIXES } from "@shepherdjerred/ops-model/entity-refs.ts";
import {
  EntityOptionList,
  useEntitySearch,
  type EntityOption,
  type EntitySearchFn,
} from "./entity-picker.tsx";

const DEFAULT_MENTION_PREFIXES: readonly string[] = [
  ...ENTITY_PREFIXES.keys(),
  "EXP",
  "ERR",
];

const MAX_MENTION_LOOKBACK = 64;
const VALID_LEFT_BOUNDARY = /^$|[\s([{"'`]/u;
const MENTION_BODY = /^[\w-]*$/u;

export type ActiveMention = {
  /** Upper-case prefix that triggered the mention (e.g. `AI`, `INC`, `EXP`). */
  readonly prefix: string;
  /** Full typed token before the caret (e.g. `AI-` or `AI-12`). */
  readonly query: string;
  /** Start offset of the mention token in the textarea value. */
  readonly start: number;
  /** End offset (caret position) of the mention token in the textarea value. */
  readonly end: number;
};

/**
 * Finds an active entity-reference mention token immediately preceding `caret`
 * (for example `AI-`, `INC-4`, `EXP-`, `ERR-`, `MB-105`).
 */
export function findActiveMention(
  text: string,
  caret: number,
  prefixes: readonly string[] = DEFAULT_MENTION_PREFIXES,
): ActiveMention | null {
  if (caret <= 0 || caret > text.length) return null;
  const windowStart = Math.max(0, caret - MAX_MENTION_LOOKBACK);
  const before = text.slice(windowStart, caret);
  const whitespace = /\s/u;
  let tokenOffset = before.length;
  while (tokenOffset > 0 && !whitespace.test(before[tokenOffset - 1] ?? "")) {
    tokenOffset -= 1;
  }
  const rawToken = before.slice(tokenOffset);
  // Allow opening punctuation right before the prefix, e.g. `(AI-12`.
  const leadingPunct = /^[([{"'`]+/u.exec(rawToken)?.[0].length ?? 0;
  const token = rawToken.slice(leadingPunct);
  const start = windowStart + tokenOffset + leadingPunct;
  const charBefore = start > 0 ? (text[start - 1] ?? "") : "";
  if (!VALID_LEFT_BOUNDARY.test(charBefore)) return null;

  const dash = token.indexOf("-");
  if (dash <= 0) return null;
  const prefix = token.slice(0, dash).toUpperCase();
  const suffix = token.slice(dash + 1);
  if (!MENTION_BODY.test(suffix)) return null;

  const known = prefixes.some((entry) => entry.toUpperCase() === prefix);
  if (!known) return null;

  return {
    prefix,
    query: `${prefix}-${suffix}`,
    start,
    end: caret,
  };
}

/**
 * Replaces `mention` in `text` with the selected canonical entity `id`,
 * inserting a trailing space unless one (or closing punctuation) follows.
 */
export function applyMentionSelection(
  text: string,
  mention: ActiveMention,
  id: string,
): { readonly value: string; readonly caret: number } {
  const after = text.slice(mention.end);
  const needsSpace = after.length === 0 || !/^[\s.,;:!?)\]}"']/u.test(after);
  const inserted = needsSpace ? `${id} ` : id;
  const value = `${text.slice(0, mention.start)}${inserted}${after}`;
  return { value, caret: mention.start + inserted.length };
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref !== undefined && ref !== null) {
    ref.current = value;
  }
}

export type MentionTextareaProps = Omit<
  ComponentPropsWithoutRef<"textarea">,
  "value"
> & {
  readonly ref?: Ref<HTMLTextAreaElement>;
  readonly value: string;
  /** Called with the updated string on typing or mention insertion. */
  readonly onValueChange?: (value: string) => void;
  /**
   * Caller-supplied search callback for entity suggestions. When omitted,
   * the textarea renders with no autocomplete overhead.
   */
  readonly search?: EntitySearchFn;
  /** Override the prefixes that trigger autocomplete. */
  readonly prefixes?: readonly string[];
  readonly debounceMs?: number;
};

type PopupCoords = {
  readonly top: number;
  readonly left: number;
  readonly width: number;
};

type MentionKeyActions = {
  readonly move: (delta: number) => void;
  readonly choose: (option: EntityOption) => void;
  readonly dismiss: () => void;
};

function handleMentionKey(
  event: KeyboardEvent<HTMLTextAreaElement>,
  options: readonly EntityOption[],
  activeIndex: number,
  actions: MentionKeyActions,
): boolean {
  switch (event.key) {
    case "ArrowDown": {
      if (options.length === 0) return false;
      event.preventDefault();
      actions.move(1);
      return true;
    }
    case "ArrowUp": {
      if (options.length === 0) return false;
      event.preventDefault();
      actions.move(-1);
      return true;
    }
    case "Enter":
    case "Tab": {
      const chosen = options[activeIndex];
      if (chosen === undefined) return false;
      event.preventDefault();
      actions.choose(chosen);
      return true;
    }
    case "Escape": {
      event.preventDefault();
      actions.dismiss();
      return true;
    }
    default:
      return false;
  }
}

function computePopupCoords(
  element: HTMLTextAreaElement | null,
): PopupCoords | null {
  if (element === null) return null;
  const rect = element.getBoundingClientRect();
  return {
    top: rect.bottom + 4,
    left: rect.left,
    width: Math.min(Math.max(rect.width, 240), 380),
  };
}

function MentionPopup({
  listId,
  coords,
  options,
  activeIndex,
  loading,
  onHover,
  onSelect,
}: {
  readonly listId: string;
  readonly coords: PopupCoords;
  readonly options: readonly EntityOption[];
  readonly activeIndex: number;
  readonly loading: boolean;
  readonly onHover: (index: number) => void;
  readonly onSelect: (option: EntityOption) => void;
}): React.JSX.Element | null {
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="ui-popover"
      style={{
        position: "fixed",
        top: `${String(coords.top)}px`,
        left: `${String(coords.left)}px`,
        width: `${String(coords.width)}px`,
        zIndex: 60,
        padding: "4px",
      }}
    >
      <EntityOptionList
        id={listId}
        label="Entity suggestions"
        options={options}
        activeIndex={activeIndex}
        loading={loading}
        onHover={onHover}
        onSelect={onSelect}
      />
    </div>,
    document.body,
  );
}

/**
 * Progressive wrapper around a standard `<textarea>` that triggers entity-ref
 * autocomplete when typing known prefixes (`AI-`, `INC-`, `EXP-`, `ERR-`,
 * `MB-`, etc.) without adding wrapper elements or altering textarea layout.
 */
export function MentionTextarea({
  ref,
  value,
  onValueChange,
  onChange,
  onKeyDown,
  onSelect,
  onBlur,
  search,
  prefixes = DEFAULT_MENTION_PREFIXES,
  debounceMs = 120,
  ...rest
}: MentionTextareaProps): React.JSX.Element {
  const listId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [mention, setMention] = useState<ActiveMention | null>(null);
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const [coords, setCoords] = useState<PopupCoords | null>(null);
  const {
    options,
    loading,
    activeIndex,
    setActiveIndex,
    trigger: runSearch,
    clear,
  } = useEntitySearch(search, debounceMs);

  const updateCoords = useCallback(() => {
    const next = computePopupCoords(textareaRef.current);
    if (next !== null) setCoords(next);
  }, []);

  const syncMention = useCallback(
    (nextText: string, caret: number) => {
      if (search === undefined) return;
      const found = findActiveMention(nextText, caret, prefixes);
      if (found === null) {
        setMention(null);
        setDismissedStart(null);
        clear();
        return;
      }
      if (dismissedStart === found.start) {
        setMention(null);
        return;
      }
      setMention(found);
      updateCoords();
      runSearch(found.query);
    },
    [clear, dismissedStart, prefixes, runSearch, search, updateCoords],
  );

  const selectOption = useCallback(
    (option: EntityOption) => {
      if (mention === null) return;
      const applied = applyMentionSelection(value, mention, option.id);
      setMention(null);
      setDismissedStart(null);
      clear();
      onValueChange?.(applied.value);
      const element = textareaRef.current;
      if (element !== null) {
        requestAnimationFrame(() => {
          element.focus();
          element.setSelectionRange(applied.caret, applied.caret);
        });
      }
    },
    [clear, mention, onValueChange, value],
  );

  const hasSearch = search !== undefined;
  const popupOpen =
    mention !== null &&
    hasSearch &&
    (loading || options.length > 0) &&
    coords !== null;

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    onChange?.(event);
    onValueChange?.(event.target.value);
    syncMention(event.target.value, event.target.selectionStart);
  };

  const handleSelect = (event: SyntheticEvent<HTMLTextAreaElement>) => {
    onSelect?.(event);
    const target = event.currentTarget;
    syncMention(target.value, target.selectionStart);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      popupOpen &&
      handleMentionKey(event, options, activeIndex, {
        move: (delta) => {
          setActiveIndex(
            (prev) => (prev + delta + options.length) % options.length,
          );
        },
        choose: selectOption,
        dismiss: () => {
          setDismissedStart(mention.start);
          setMention(null);
          clear();
        },
      })
    ) {
      return;
    }
    onKeyDown?.(event);
  };

  const handleBlur = (event: FocusEvent<HTMLTextAreaElement>) => {
    setMention(null);
    clear();
    onBlur?.(event);
  };

  const activeOptionId =
    popupOpen && options[activeIndex] !== undefined
      ? `${listId}-option-${String(activeIndex)}`
      : undefined;

  const ariaProps = hasSearch
    ? {
        role: "combobox" as const,
        "aria-autocomplete": "list" as const,
        "aria-expanded": popupOpen,
        "aria-controls": popupOpen ? listId : undefined,
        "aria-activedescendant": activeOptionId,
      }
    : {};

  return (
    <>
      <textarea
        ref={(node) => {
          textareaRef.current = node;
          assignRef(ref, node);
        }}
        value={value}
        onChange={handleChange}
        onSelect={handleSelect}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        {...ariaProps}
        {...rest}
      />
      {popupOpen ? (
        <MentionPopup
          listId={listId}
          coords={coords}
          options={options}
          activeIndex={activeIndex}
          loading={loading}
          onHover={setActiveIndex}
          onSelect={selectOption}
        />
      ) : null}
    </>
  );
}
