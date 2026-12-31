/** What every chart has around it: a legend, and its values as a table. */
import { useCallback, useState, type ReactNode } from "react";
import { DataTable, type DataColumn } from "@shepherdjerred/storm-theme/react";
import "./charts.css";

export type ChartTableRow = {
  readonly key: string;
  readonly header: string;
  /** One cell for each of the table's value columns. */
  readonly cells: readonly string[];
};

export type ChartLegendItem = {
  readonly name: string;
  /** Decorative: the line or fill that stands for the name. */
  readonly swatch: ReactNode;
};

function tableColumns(
  first: string,
  names: readonly string[],
): DataColumn<ChartTableRow>[] {
  return [
    {
      key: "row",
      header: first,
      rowHeader: true,
      cell: (row) => <span className="statsChartRow">{row.header}</span>,
    },
    ...names.map((name, index) => ({
      key: `value-${String(index)}`,
      header: name,
      align: "end" as const,
      cell: (row: ChartTableRow) => row.cells[index],
    })),
  ];
}

export function ChartFrame({
  label,
  legend = [],
  rowTitle,
  columnTitles,
  rows,
  children,
}: {
  /** Names the chart and its table. */
  readonly label: string;
  readonly legend?: readonly ChartLegendItem[];
  readonly rowTitle: string;
  readonly columnTitles: readonly string[];
  readonly rows: readonly ChartTableRow[];
  readonly children: ReactNode;
}): ReactNode {
  return (
    <figure className="statsChart">
      {legend.length === 0 ? null : (
        <ul className="statsChartLegend" aria-label="Legend">
          {legend.map(({ name, swatch }) => (
            <li key={name}>
              {swatch}
              <span>{name}</span>
            </li>
          ))}
        </ul>
      )}
      {children}
      <details className="statsChartTable">
        <summary>View as a table</summary>
        <DataTable
          caption={label}
          columns={tableColumns(rowTitle, columnTitles)}
          rows={rows}
          rowKey={(row) => row.key}
        />
      </details>
    </figure>
  );
}

export function EmptyChart({ label }: { readonly label: string }): ReactNode {
  return (
    <p className="statsChartEmpty stormMuted">{label}: nothing to show yet.</p>
  );
}

/**
 * The element's width, so a chart is drawn at one unit per pixel and its text
 * keeps its size. Zero until measured.
 */
export function useMeasuredWidth() {
  const [width, setWidth] = useState(0);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return;
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.floor(entry?.contentRect.width ?? 0));
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  return [measure, width] as const;
}
