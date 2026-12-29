import { SearchField, useSearchShortcut } from "@shepherdjerred/console-ui";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import { useId, useRef } from "react";

import {
  CATEGORY_FILTER_LABELS,
  type ValleySegment,
} from "./periodic-table-model.ts";
import type { PeriodicCategory } from "./periodic-table-specs.ts";

const CATEGORY_ORDER: readonly (PeriodicCategory | "all")[] = [
  "all",
  "console",
  "product",
  "storm",
  "platform",
];

export function PeriodicToolbar({
  query,
  category,
  counts,
  onQueryChange,
  onCategoryChange,
}: {
  readonly query: string;
  readonly category: PeriodicCategory | "all";
  readonly counts: Readonly<Record<PeriodicCategory | "all", number>>;
  readonly onQueryChange: (value: string) => void;
  readonly onCategoryChange: (cat: PeriodicCategory | "all") => void;
}): React.JSX.Element {
  const filterId = useId();
  const filterRef = useRef<HTMLInputElement>(null);
  useSearchShortcut(filterRef);

  return (
    <div className="pt-toolbar">
      <div className="pt-filter-box">
        <SearchField
          ref={filterRef}
          id={filterId}
          label="Filter periodic table"
          placeholder="Filter symbol, name, or id… (/)"
          value={query}
          onChange={(event) => {
            onQueryChange(event.currentTarget.value);
          }}
        />
      </div>

      <div
        className="pt-cat-group"
        role="group"
        aria-label="Filter by category"
      >
        {CATEGORY_ORDER.map((cat) => (
          <button
            key={cat}
            type="button"
            className="pt-cat-btn"
            aria-pressed={category === cat}
            onClick={() => {
              onCategoryChange(cat);
            }}
          >
            {cat === "all" ? null : (
              <span
                className="pt-cat-swatch"
                data-cat={cat}
                aria-hidden="true"
              />
            )}
            <span>{cat === "all" ? "All" : CATEGORY_FILTER_LABELS[cat]}</span>
            <span className="pt-cat-count mono">{counts[cat]}</span>
          </button>
        ))}
      </div>

      <div className="pt-toolbar-key" aria-label="Status key">
        <span>
          <span className="pt-key-glyph" data-sev="ok" aria-hidden="true">
            ●
          </span>{" "}
          Healthy
        </span>
        <span>
          <span className="pt-key-glyph" data-sev="info" aria-hidden="true">
            ◆
          </span>{" "}
          Review
        </span>
        <span>
          <span className="pt-key-glyph" data-sev="warning" aria-hidden="true">
            ▲
          </span>{" "}
          Warn
        </span>
        <span>
          <span className="pt-key-glyph" data-sev="error" aria-hidden="true">
            ✕
          </span>{" "}
          Error
        </span>
      </div>
    </div>
  );
}

export function PeriodicValley({
  segments,
  activeSeverity,
  hasFilter,
  matchCount,
  totalCount,
  filterSummary,
  onSelectSeverity,
  onReset,
}: {
  readonly segments: readonly ValleySegment[];
  readonly activeSeverity: Severity | null;
  readonly hasFilter: boolean;
  readonly matchCount: number;
  readonly totalCount: number;
  readonly filterSummary: string;
  readonly onSelectSeverity: (sev: Severity | null) => void;
  readonly onReset: () => void;
}): React.JSX.Element {
  return (
    <div className="pt-valley" aria-label="Fleet health summary">
      <div
        className="pt-valley-strip"
        role="group"
        aria-label="Filter by status"
      >
        {segments.map((seg) => {
          const pressed = activeSeverity === seg.severity;
          return (
            <button
              key={seg.severity}
              type="button"
              className="pt-valley-seg"
              data-sev={seg.severity}
              aria-pressed={pressed}
              onClick={() => {
                onSelectSeverity(pressed ? null : seg.severity);
              }}
            >
              <span className="pt-valley-num mono">{seg.count}</span>
              <span className="pt-valley-word">
                <span
                  className="pt-key-glyph"
                  data-sev={seg.severity}
                  aria-hidden="true"
                >
                  {seg.glyph}
                </span>{" "}
                {seg.word}
              </span>
              {seg.symbols.length > 0 ? (
                <span className="pt-valley-refs mono">
                  {seg.symbols.join(", ")}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div className="pt-valley-caption">
        {hasFilter ? (
          <>
            <span>
              Showing{" "}
              <strong className="mono pt-valley-match-count">
                {matchCount}
              </strong>{" "}
              of {totalCount} ({filterSummary})
            </span>
            <button type="button" className="pt-valley-reset" onClick={onReset}>
              Reset
            </button>
          </>
        ) : (
          <span>Click any status to isolate matching elements</span>
        )}
      </div>
    </div>
  );
}
