import { useCallback, useRef, useState } from "react";
import { SearchIcon } from "lucide-react";
import { useLocation } from "react-router";
import { classNames } from "./class-names.ts";
import styles from "./search-field.module.css";

const cx = classNames(styles);

/** Default pause after the last keystroke before `onChange` fires. */
const DEFAULT_DEBOUNCE_MS = 250;

type SearchFieldProps = {
  /** The field's name, for assistive technology. */
  label: string;
  placeholder: string;
  /** The search the address holds. */
  query: string;
  /** The most characters the read behind it accepts. */
  limit: number;
  /** Delay before sending a non-empty query; defaults to 250 ms. */
  debounceMs?: number;
  onChange: (query: string) => void;
};

function currentAddress(): string | null {
  return "location" in globalThis
    ? `${globalThis.location.pathname}${globalThis.location.search}`
    : null;
}

/**
 * Debounces non-empty search text while flushing empty clears immediately and
 * suppressing callbacks during IME composition or after navigation changes.
 */
export function createSearchDebounce(options: {
  debounceMs: () => number;
  onFlush: (trimmed: string) => void;
  readAddress?: () => string | null;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let composing = false;
  const readAddress = options.readAddress ?? currentAddress;

  function cancel() {
    globalThis.clearTimeout(timer);
    timer = undefined;
  }

  function flush(value: string) {
    cancel();
    options.onFlush(value.trim());
  }

  function schedule(value: string) {
    cancel();
    const trimmed = value.trim();
    const delay = options.debounceMs();
    if (trimmed === "" || delay <= 0) {
      options.onFlush(trimmed);
      return;
    }
    const typedAt = readAddress();
    timer = globalThis.setTimeout(() => {
      timer = undefined;
      if (typedAt === null || readAddress() === typedAt) {
        options.onFlush(trimmed);
      }
    }, delay);
  }

  return {
    cancel,
    onChange(value: string, eventComposing: boolean) {
      if (composing || eventComposing) {
        cancel();
        return;
      }
      schedule(value);
    },
    onCompositionStart() {
      composing = true;
      cancel();
    },
    onCompositionEnd(value: string) {
      composing = false;
      schedule(value);
    },
    onEnter(value: string, eventComposing: boolean) {
      if (!composing && !eventComposing) flush(value);
    },
  };
}

/**
 * A search field whose text lives in the page's address.
 *
 * It keeps its own text so typing never waits on the address, and takes the
 * address's text again whenever something else changes it (Back, a cleared
 * filter). Non-empty changes are debounced while skipping unfinished IME
 * composition; clearing to empty flushes immediately.
 */
export function SearchField({
  label,
  placeholder,
  query,
  limit,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  onChange,
}: SearchFieldProps) {
  const { key } = useLocation();
  const [draft, setDraft] = useState<{
    readonly text: string;
    readonly key: string;
    readonly asked: string;
  } | null>(null);
  const matchesDraft =
    draft !== null && (draft.key === key || draft.asked === query);
  const text = matchesDraft ? draft.text : query;
  const latest = useRef({ debounceMs, onChange });
  const controller = useRef<ReturnType<typeof createSearchDebounce> | null>(
    null,
  );
  function getController() {
    latest.current = { debounceMs, onChange };
    controller.current ??= createSearchDebounce({
      debounceMs: () => latest.current.debounceMs,
      onFlush: (trimmed) => {
        setDraft((current) =>
          current === null ? null : { ...current, asked: trimmed },
        );
        latest.current.onChange(trimmed);
      },
    });
    return controller.current;
  }
  const cleanupOnUnmount = useCallback(
    () => () => {
      controller.current?.cancel();
    },
    [],
  );

  return (
    <label className={cx("field")}>
      <SearchIcon aria-hidden="true" />
      <span className="sr-only">{label}</span>
      <input
        ref={cleanupOnUnmount}
        type="search"
        placeholder={placeholder}
        value={text}
        maxLength={limit}
        enterKeyHint="search"
        onChange={(event) => {
          const next = event.target.value;
          setDraft((current) => ({
            text: next,
            key,
            asked:
              current !== null &&
              (current.key === key || current.asked === query)
                ? current.asked
                : query,
          }));
          const { nativeEvent } = event;
          getController().onChange(
            next,
            nativeEvent instanceof InputEvent && nativeEvent.isComposing,
          );
        }}
        onCompositionStart={() => {
          getController().onCompositionStart();
        }}
        onCompositionEnd={(event) => {
          getController().onCompositionEnd(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            getController().onEnter(
              event.currentTarget.value,
              event.nativeEvent.isComposing,
            );
          }
        }}
      />
    </label>
  );
}
