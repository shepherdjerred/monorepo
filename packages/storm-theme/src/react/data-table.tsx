import { useCallback, useId, useState, type ReactNode } from "react";

export type SortDirection = "ascending" | "descending";

export type DataSort = {
  readonly column: string;
  readonly direction: SortDirection;
};

export type DataColumn<Row> = {
  readonly key: string;
  readonly header: string;
  /** Keeps the header for screen readers only, as for a rank column. */
  readonly hideHeader?: boolean;
  readonly cell: (row: Row, index: number) => ReactNode;
  /** `end` for numbers. */
  readonly align?: "start" | "end";
  /** Marks the cell that names the row. */
  readonly rowHeader?: boolean;
  /** Makes the column sortable; the value is the first direction it sorts. */
  readonly sortable?: SortDirection;
};

export type DataTableProps<Row> = {
  readonly columns: readonly DataColumn<Row>[];
  /** Already sorted: the table never reorders rows. */
  readonly rows: readonly Row[];
  readonly rowKey: (row: Row) => string;
  /** Names the table for assistive technology. */
  readonly caption: string;
  readonly sort?: DataSort | undefined;
  readonly onSort?: (sort: DataSort) => void;
  /** Shown when there are no rows. */
  readonly empty?: ReactNode;
};

/** A scrolling region needs a tab stop; one that fits must not have it. */
function useOverflow() {
  const [overflows, setOverflows] = useState(false);
  const ref = useCallback((element: HTMLDivElement) => {
    const measure = () => {
      setOverflows(element.scrollWidth > element.clientWidth + 1);
    };
    // Now, so the first paint has the tab stop; the observer reports later.
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => {
      observer.disconnect();
    };
  }, []);
  return { ref, overflows };
}

function nextSort<Row>(
  column: DataColumn<Row>,
  first: SortDirection,
  sort: DataSort | undefined,
): DataSort {
  if (sort?.column !== column.key)
    return { column: column.key, direction: first };
  return {
    column: column.key,
    direction: sort.direction === "ascending" ? "descending" : "ascending",
  };
}

export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  caption,
  sort,
  onSort,
  empty = "Nothing to show yet.",
}: DataTableProps<Row>): ReactNode {
  const captionId = useId();
  const { ref, overflows } = useOverflow();
  const [status, setStatus] = useState("");

  function header(column: DataColumn<Row>): ReactNode {
    const first = column.sortable;
    if (first === undefined || onSort === undefined)
      return column.hideHeader === true ? (
        <span className="stormVisuallyHidden">{column.header}</span>
      ) : (
        column.header
      );
    return (
      <button
        type="button"
        aria-description="Sortable"
        onClick={() => {
          const next = nextSort(column, first, sort);
          onSort(next);
          setStatus(`Sorted by ${column.header}, ${next.direction}`);
        }}
      >
        {column.header}
        <span className="stormTableArrow" aria-hidden="true" />
      </button>
    );
  }

  return (
    <div className="stormTable">
      <div
        ref={ref}
        className="stormTableScroll"
        role="region"
        aria-labelledby={captionId}
        tabIndex={overflows ? 0 : undefined}
      >
        <table>
          <caption id={captionId} className="stormVisuallyHidden">
            {caption}
          </caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  data-align={column.align}
                  aria-sort={
                    sort?.column === column.key ? sort.direction : undefined
                  }
                >
                  {header(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={rowKey(row)}>
                {columns.map((column) =>
                  column.rowHeader === true ? (
                    <th key={column.key} scope="row" data-align={column.align}>
                      {column.cell(row, index)}
                    </th>
                  ) : (
                    <td key={column.key} data-align={column.align}>
                      {column.cell(row, index)}
                    </td>
                  ),
                )}
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td className="stormMuted" colSpan={columns.length}>
                  {empty}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <span className="stormVisuallyHidden" role="status">
        {status}
      </span>
    </div>
  );
}
