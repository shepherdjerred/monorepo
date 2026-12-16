import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRightIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@shepherdjerred/console-ui/components/button.tsx";
import { State } from "@shepherdjerred/console-ui/components/state.tsx";
import { formatExact } from "@shepherdjerred/console-ui/format/format.ts";
import type { Severity } from "@shepherdjerred/console-ui/tokens.ts";

export type LogEntry = {
  readonly id: string;
  readonly timestampMs: number;
  readonly severity: Severity;
  readonly levelLabel?: string;
  readonly service?: string;
  readonly message: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly fields?: Readonly<Record<string, unknown>>;
};

export type LogStreamViewerProps = {
  readonly entries: readonly LogEntry[];
  readonly label?: string;
  /** Maximum scrollable height of the virtualized viewport in pixels (default 420). */
  readonly maxHeight?: number;
  readonly emptyMessage?: string;
};

const LEVEL_BADGE: Readonly<Record<Severity, string>> = {
  error: "ERROR",
  warning: "WARN",
  info: "INFO",
  ok: "OK",
  unknown: "LOG",
};

function labelFilterKey(key: string, value: string): string {
  return `${key}=${value}`;
}

/**
 * Virtualized structured log stream viewer with severity coloring, clickable
 * label filter chips, and expandable JSON detail rows.
 */
export function LogStreamViewer({
  entries,
  label = "Log stream",
  maxHeight = 420,
  emptyMessage = "No log lines matched this query.",
}: LogStreamViewerProps): React.JSX.Element {
  const [activeFilters, setActiveFilters] = useState<readonly string[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const availableLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      if (entry.service !== undefined) {
        const key = labelFilterKey("service", entry.service);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      for (const [k, v] of Object.entries(entry.labels ?? {})) {
        const key = labelFilterKey(k, v);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12);
  }, [entries]);

  const filtered = useMemo(() => {
    if (activeFilters.length === 0) return entries;
    return entries.filter((entry) =>
      activeFilters.every((token) => {
        const eq = token.indexOf("=");
        const k = token.slice(0, eq);
        const v = token.slice(eq + 1);
        if (k === "service" && entry.service === v) return true;
        return entry.labels?.[k] === v;
      }),
    );
  }, [activeFilters, entries]);

  const toggleFilter = (token: string): void => {
    setActiveFilters((current) =>
      current.includes(token)
        ? current.filter((item) => item !== token)
        : [...current, token],
    );
  };

  const virtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (filtered[index]?.id === expandedId ? 156 : 32),
    overscan: 8,
  });

  if (entries.length === 0) {
    return <State kind="empty">{emptyMessage}</State>;
  }

  return (
    <div className="ui-log-viewer">
      {availableLabels.length === 0 ? null : (
        <div
          className="ui-log-filters"
          role="group"
          aria-label="Filter logs by label"
        >
          {availableLabels.map(([token, count]) => {
            const active = activeFilters.includes(token);
            return (
              <button
                key={token}
                type="button"
                className="ui-log-filter-chip"
                aria-pressed={active}
                onClick={() => {
                  toggleFilter(token);
                }}
              >
                <span>{token}</span>
                <span className="ui-log-filter-count">{String(count)}</span>
              </button>
            );
          })}
          {activeFilters.length === 0 ? null : (
            <Button
              onClick={() => {
                setActiveFilters([]);
              }}
            >
              Clear
            </Button>
          )}
        </div>
      )}

      {filtered.length === 0 ? (
        <State kind="empty">No log lines match the active label filters.</State>
      ) : (
        <div
          ref={scrollRef}
          className="ui-log-viewport"
          style={{ maxHeight }}
          role="region"
          aria-label={label}
          tabIndex={0}
        >
          <div
            className="ui-log-canvas"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const entry = filtered[virtualRow.index];
              if (entry === undefined) return null;
              const expanded = expandedId === entry.id;
              const detailPayload = {
                ...(entry.labels === undefined ? {} : { labels: entry.labels }),
                ...(entry.fields === undefined ? {} : { fields: entry.fields }),
              };
              return (
                <div
                  key={entry.id}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  className="ui-log-item"
                  style={{
                    transform: `translateY(${String(virtualRow.start)}px)`,
                  }}
                >
                  <button
                    type="button"
                    className="ui-log-row"
                    data-sev={entry.severity}
                    aria-expanded={expanded}
                    onClick={() => {
                      setExpandedId(expanded ? null : entry.id);
                    }}
                  >
                    <ChevronRightIcon
                      className="ui-log-chevron"
                      data-open={expanded ? "true" : undefined}
                      aria-hidden="true"
                    />
                    <span className="ui-log-time">
                      {formatExact(entry.timestampMs, {
                        precision: "second",
                      })}
                    </span>
                    <span className="ui-log-level" data-sev={entry.severity}>
                      {entry.levelLabel ?? LEVEL_BADGE[entry.severity]}
                    </span>
                    <span className="ui-log-service">
                      {entry.service ?? "—"}
                    </span>
                    <span className="ui-log-message">{entry.message}</span>
                  </button>
                  {expanded ? (
                    <pre className="ui-log-detail">
                      {JSON.stringify(
                        Object.keys(detailPayload).length === 0
                          ? {
                              id: entry.id,
                              timestampMs: entry.timestampMs,
                              message: entry.message,
                            }
                          : detailPayload,
                        null,
                        2,
                      )}
                    </pre>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
