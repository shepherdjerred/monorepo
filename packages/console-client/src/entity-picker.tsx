import {
  useCallback,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { Popover } from "@shepherdjerred/console-ui/components/overlays/popover.tsx";
import { SearchField } from "@shepherdjerred/console-ui/components/search-field.tsx";
import type { EntityKind } from "@shepherdjerred/ops-model/entity-refs.ts";
import { EntityChip } from "./entity-chip.tsx";

export type EntityOption = {
  /** Canonical ref id (e.g. `AI-123`, `INC-45`, `FM-12`, `MB-1050`). */
  readonly id: string;
  /** Human-readable title or summary. */
  readonly title: string;
  /** Optional secondary metadata (status, category, or team). */
  readonly detail?: string;
  /** Optional explicit kind override. */
  readonly kind?: EntityKind;
};

export type EntitySearchFn = (
  query: string,
  signal: AbortSignal,
) => Promise<readonly EntityOption[]> | readonly EntityOption[];

export type EntityOptionListProps = {
  readonly id: string;
  readonly label: string;
  readonly options: readonly EntityOption[];
  readonly activeIndex: number;
  readonly loading?: boolean;
  readonly emptyText?: string;
  readonly onHover: (index: number) => void;
  readonly onSelect: (option: EntityOption) => void;
};

/** Shared option list used by both `EntityPicker` and `MentionTextarea`. */
export function EntityOptionList({
  id,
  label,
  options,
  activeIndex,
  loading = false,
  emptyText = "No matching entities.",
  onHover,
  onSelect,
}: EntityOptionListProps): React.JSX.Element {
  return (
    <div
      id={id}
      role="listbox"
      aria-label={label}
      className="ui-menu"
      style={{ maxHeight: "240px", overflowY: "auto" }}
    >
      {loading && options.length === 0 ? (
        <div className="ui-menu-label" role="status">
          Searching…
        </div>
      ) : options.length === 0 ? (
        <div className="ui-menu-label">{emptyText}</div>
      ) : (
        options.map((option, index) => {
          const active = index === activeIndex;
          return (
            <button
              key={option.id}
              id={`${id}-option-${String(index)}`}
              type="button"
              role="option"
              aria-selected={active}
              className="ui-menu-item"
              data-highlighted={active ? "" : undefined}
              onMouseDown={(event) => {
                // Keep focus on the input/textarea when picking with the mouse.
                event.preventDefault();
              }}
              onMouseEnter={() => {
                onHover(index);
              }}
              onClick={() => {
                onSelect(option);
              }}
              style={{
                width: "100%",
                border: 0,
                background: "transparent",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <EntityChip refId={option.id} interactive={false} />
              <span className="ui-menu-text">
                <span className="ui-menu-label-text">{option.title}</span>
                {option.detail === undefined ? null : (
                  <span className="ui-menu-description">{option.detail}</span>
                )}
              </span>
            </button>
          );
        })
      )}
    </div>
  );
}

export type EntityPickerProps = {
  /** Caller-supplied sync or async search function. */
  readonly search: EntitySearchFn;
  /** Called when the user selects an entity option. */
  readonly onSelect: (option: EntityOption) => void;
  /**
   * Optional trigger element. When provided, renders inside a `Popover`
   * anchored to the trigger; when omitted, renders inline.
   */
  readonly trigger?: ReactElement;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly placeholder?: string;
  readonly label?: string;
  readonly emptyText?: string;
  readonly debounceMs?: number;
};

export type EntitySearchState = {
  readonly options: readonly EntityOption[];
  readonly loading: boolean;
  readonly activeIndex: number;
  readonly setActiveIndex: (next: number | ((prev: number) => number)) => void;
  readonly trigger: (query: string) => void;
  readonly clear: () => void;
};

/** Event-driven debounced, abort-safe search hook for `EntityPicker` and `MentionTextarea`. */
export function useEntitySearch(
  search: EntitySearchFn | undefined,
  debounceMs: number,
): EntitySearchState {
  const [options, setOptions] = useState<readonly EntityOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const abortPending = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (controllerRef.current !== null) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
  }, []);

  const clear = useCallback(() => {
    abortPending();
    setOptions([]);
    setLoading(false);
    setActiveIndex(0);
  }, [abortPending]);

  const trigger = useCallback(
    (query: string) => {
      abortPending();
      if (search === undefined) {
        setOptions([]);
        setLoading(false);
        return;
      }

      const controller = new AbortController();
      controllerRef.current = controller;

      const execute = async () => {
        setLoading(true);
        try {
          const result = await search(query, controller.signal);
          if (!controller.signal.aborted) {
            setOptions(result);
            setActiveIndex(0);
          }
        } catch {
          if (!controller.signal.aborted) {
            setOptions([]);
          }
        } finally {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        }
      };

      if (debounceMs <= 0) {
        void execute();
      } else {
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          void execute();
        }, debounceMs);
      }
    },
    [abortPending, debounceMs, search],
  );

  return { options, loading, activeIndex, setActiveIndex, trigger, clear };
}

/**
 * Lightweight searchable entity reference picker. Decoupled from any single
 * backend via the caller-supplied `search` callback.
 */
export function EntityPicker({
  search,
  onSelect,
  trigger,
  open: controlledOpen,
  onOpenChange,
  placeholder = "Search entities (AI-123, INC-4)…",
  label = "Pick entity",
  emptyText = "No matching entities.",
  debounceMs = 150,
}: EntityPickerProps): React.JSX.Element {
  const listId = useId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const [query, setQuery] = useState("");
  const {
    options,
    loading,
    activeIndex,
    setActiveIndex,
    trigger: runSearch,
    clear,
  } = useEntitySearch(search, debounceMs);

  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
    if (next) {
      runSearch(query);
    } else {
      clear();
    }
  };

  const handleSelect = (option: EntityOption) => {
    onSelect(option);
    setQuery("");
    if (trigger !== undefined) {
      setOpen(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (options.length === 0) return;
    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % options.length);
        break;
      }
      case "ArrowUp": {
        event.preventDefault();
        setActiveIndex((prev) => (prev - 1 + options.length) % options.length);
        break;
      }
      case "Enter": {
        const chosen = options[activeIndex];
        if (chosen !== undefined) {
          event.preventDefault();
          handleSelect(chosen);
        }
        break;
      }
      default:
        break;
    }
  };

  const panel = (
    <div
      onKeyDown={handleKeyDown}
      style={{ display: "flex", flexDirection: "column", gap: "6px" }}
    >
      <SearchField
        value={query}
        onFocus={() => {
          if (!loading && options.length === 0) {
            runSearch(query);
          }
        }}
        onChange={(event) => {
          const next = event.target.value;
          setQuery(next);
          runSearch(next);
        }}
        label={label}
        placeholder={placeholder}
      />
      <EntityOptionList
        id={listId}
        label={label}
        options={options}
        activeIndex={activeIndex}
        loading={loading}
        emptyText={emptyText}
        onHover={setActiveIndex}
        onSelect={handleSelect}
      />
    </div>
  );

  if (trigger === undefined) {
    return panel;
  }

  return (
    <Popover
      trigger={trigger}
      label={label}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
      }}
      size="md"
    >
      {panel}
    </Popover>
  );
}
