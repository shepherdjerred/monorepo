import { IconButton } from "@shepherdjerred/console-ui";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useLayoutEffect, useRef, type RefCallback } from "react";

import type { SessionTurn } from "#modules/llm/reports/schema.ts";
import { formatTokens } from "#modules/llm/workbench/format.ts";

import { factsFromTurn, promptSplit } from "./request-facts.ts";

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest(
        "input, textarea, select, [role='combobox'], [role='dialog']",
      ) !== null)
  );
}

/**
 * `[` and `]` step through the turns while the returned ref is mounted. They
 * are captured, so they win over the sidebar's own `[`, which skips a handled
 * key.
 */
function turnKeys(step: (delta: -1 | 1) => void): RefCallback<HTMLElement> {
  const onKeyDown = (event: KeyboardEvent): void => {
    const delta = event.key === "[" ? -1 : event.key === "]" ? 1 : null;
    if (
      delta === null ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      isTyping(event.target)
    ) {
      return;
    }
    event.preventDefault();
    step(delta);
  };
  return (element) => {
    if (element === null) return;
    const target = element.ownerDocument;
    target.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      target.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  };
}

/** Bars as tall as each turn's tokens; the pressed one is on screen. */
export function SessionStepper({
  turns,
  current,
  onSelect,
}: {
  readonly turns: readonly SessionTurn[];
  /** One-based. */
  readonly current: number;
  readonly onSelect: (turn: number) => void;
}): React.JSX.Element {
  const keysRef = turnKeys((delta) => {
    const next = current + delta;
    if (next >= 1 && next <= turns.length) onSelect(next);
  });
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bars = strip.current;
    const bar = bars?.children[current - 1];
    // Only the strip scrolls; `scrollIntoView` would move the page too.
    if (bars != null && bar instanceof HTMLElement) {
      bars.scrollLeft = bar.offsetLeft - bars.clientWidth / 2;
    }
  }, [current, turns.length]);
  const sizes = turns.map((turn) => {
    const split = promptSplit(factsFromTurn(turn));
    const prompt =
      split === null
        ? turn.input_tokens
        : split.uncached + split.cached + split.written;
    return prompt + turn.output_tokens;
  });
  const largest = Math.max(1, ...sizes);
  return (
    <div className="llm-stepper" role="group" aria-label="Turns" ref={keysRef}>
      <div className="llm-stepper-head">
        <IconButton
          icon={ChevronLeftIcon}
          label="Previous turn"
          aria-keyshortcuts="["
          disabled={current <= 1}
          onClick={() => {
            onSelect(current - 1);
          }}
        />
        <strong aria-live="polite">
          {`Turn ${String(current)} of ${String(turns.length)}`}
        </strong>
        <IconButton
          icon={ChevronRightIcon}
          label="Next turn"
          aria-keyshortcuts="]"
          disabled={current >= turns.length}
          onClick={() => {
            onSelect(current + 1);
          }}
        />
        <span className="llm-muted">
          <kbd className="ui-kbd">[</kbd> <kbd className="ui-kbd">]</kbd>
        </span>
      </div>
      <div className="llm-turn-bars" ref={strip}>
        {turns.map((turn, index) => {
          const size = sizes[index] ?? 0;
          const failed = turn.status_code >= 400;
          return (
            <button
              key={turn.id}
              type="button"
              className="llm-turn-bar"
              data-failed={failed ? "" : undefined}
              aria-pressed={index + 1 === current}
              aria-label={`Turn ${String(index + 1)}, ${formatTokens(size)} tokens${failed ? `, HTTP ${String(turn.status_code)}` : ""}`}
              onClick={() => {
                onSelect(index + 1);
              }}
            >
              <span
                style={{ height: `${((size / largest) * 100).toFixed(1)}%` }}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
