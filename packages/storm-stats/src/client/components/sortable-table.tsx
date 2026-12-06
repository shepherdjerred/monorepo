import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import {
  formatSortAnnouncement,
  nextSortState,
  sortItems,
  type ClientSortState,
  type ColumnAccessor,
  type SortDirection,
} from "@shepherdjerred/storm-stats/client/sort.ts";
import { useAnnounce } from "@shepherdjerred/storm-stats/client/live-announcer.tsx";

type SortableThProps = {
  readonly label: string;
  readonly direction?: SortDirection | undefined;
  readonly numeric?: boolean | undefined;
  readonly onActivate: () => void;
};

function collectSortableHeaders(node: ReactNode, out: SortableThProps[]): void {
  for (const child of Children.toArray(node)) {
    if (isValidElement<SortableThProps>(child) && child.type === SortableTh) {
      out.push(child.props);
      continue;
    }
    if (
      isValidElement<{ readonly children?: ReactNode }>(child) &&
      child.props.children !== undefined
    ) {
      collectSortableHeaders(child.props.children, out);
    }
  }
}

/**
 * True while the element scrolls horizontally. A scrolling table region must
 * be focusable so keyboard users can scroll it, but at card widths it does not
 * scroll and a tab stop there would be an empty extra stop.
 */
export function useHorizontalOverflow(
  ref: RefObject<HTMLElement | null>,
): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    const measure = (): void => {
      setOverflows(element.scrollWidth > element.clientWidth + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) {
      observer.observe(child);
    }
    return () => {
      observer.disconnect();
    };
  }, [ref]);
  return overflows;
}

export function ResponsiveTable({
  caption,
  compact = false,
  children,
}: {
  readonly caption: string;
  readonly compact?: boolean;
  readonly children: ReactNode;
}) {
  const captionId = useId();
  const sortSelectId = useId();
  const sortableHeaders: SortableThProps[] = [];
  collectSortableHeaders(children, sortableHeaders);
  const activeIndex = sortableHeaders.findIndex(
    (col) => col.direction !== undefined,
  );
  const activeCol = sortableHeaders.find((col) => col.direction !== undefined);
  const activeDirectionText =
    activeCol?.direction === "ascending" ? "Asc" : "Desc";
  const wrapperRef = useRef<HTMLDivElement>(null);
  const scrollable = useHorizontalOverflow(wrapperRef);

  return (
    <div
      ref={wrapperRef}
      tabIndex={scrollable ? 0 : undefined}
      role="region"
      aria-labelledby={captionId}
      className="table-wrapper"
    >
      {sortableHeaders.length > 0 ? (
        <div
          className={
            compact
              ? "table-mobile-sort table-mobile-sort-compact"
              : "table-mobile-sort"
          }
          role="group"
          aria-label={`Sort ${caption}`}
        >
          <label htmlFor={sortSelectId} className="mobile-sort-label">
            Sort
          </label>
          <select
            id={sortSelectId}
            className="mobile-sort-select"
            value={activeIndex === -1 ? "" : String(activeIndex)}
            onChange={(event) => {
              const chosen = sortableHeaders[Number(event.target.value)];
              chosen?.onActivate();
            }}
          >
            {activeIndex === -1 ? (
              <option value="" disabled>
                Choose column…
              </option>
            ) : null}
            {sortableHeaders.map((col, idx) => (
              <option key={col.label} value={String(idx)}>
                {col.label}
              </option>
            ))}
          </select>
          {activeCol === undefined ? null : (
            <button
              type="button"
              className="btn mobile-sort-dir-btn"
              onClick={activeCol.onActivate}
              aria-label={`${activeDirectionText} — toggle ${activeCol.label} sort direction`}
            >
              <SortIcon direction={activeCol.direction} />
              <span>{activeDirectionText}</span>
            </button>
          )}
        </div>
      ) : null}
      <table
        className={compact ? "data-table data-table-compact" : "data-table"}
      >
        <caption id={captionId}>{caption}</caption>
        {children}
      </table>
    </div>
  );
}

function SortIcon({
  direction,
}: {
  readonly direction: SortDirection | undefined;
}) {
  if (direction === "ascending") {
    return <ArrowUp className="sort-indicator" aria-hidden="true" />;
  }
  return direction === "descending" ? (
    <ArrowDown className="sort-indicator" aria-hidden="true" />
  ) : (
    <ArrowUpDown className="sort-indicator" aria-hidden="true" />
  );
}

export function SortableTh({
  label,
  direction,
  numeric = false,
  onActivate,
}: SortableThProps) {
  return (
    <th
      scope="col"
      className={numeric ? "num-col" : undefined}
      aria-sort={direction}
    >
      <button type="button" onClick={onActivate}>
        <span>{label}</span>
        <SortIcon direction={direction} />
      </button>
    </th>
  );
}

export function useClientTableSort<T, K extends string>(options: {
  readonly rows: readonly T[];
  readonly initial: ClientSortState<NoInfer<K>> | null;
  readonly accessors: Readonly<Record<K, ColumnAccessor<T>>>;
  readonly labels: Readonly<Record<NoInfer<K>, string>>;
}) {
  const [sortState, setSortState] = useState<ClientSortState<K> | null>(
    options.initial,
  );
  const announce = useAnnounce();

  const sortedRows = useMemo(
    () => sortItems(options.rows, sortState, options.accessors),
    [options.rows, sortState, options.accessors],
  );

  function toggleColumn(column: K): void {
    const next = nextSortState(sortState, column);
    setSortState(next);
    announce(
      formatSortAnnouncement(
        options.labels[column],
        next.direction,
        options.rows.length,
      ),
    );
  }

  function directionFor(column: K): SortDirection | undefined {
    return sortState?.column === column ? sortState.direction : undefined;
  }

  function headerProps(column: K): {
    readonly direction: SortDirection | undefined;
    readonly onActivate: () => void;
  } {
    return {
      direction: directionFor(column),
      onActivate: () => {
        toggleColumn(column);
      },
    };
  }

  return {
    sortedRows,
    sortState,
    toggleColumn,
    directionFor,
    headerProps,
  };
}
