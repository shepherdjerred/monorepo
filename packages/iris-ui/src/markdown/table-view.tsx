import { Check, Copy, Download, Search } from "lucide-react";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

export type TableCellLike = {
  readonly textContent: string | null;
  readonly querySelector?: ((selectors: string) => Element | null) | undefined;
  readonly cloneNode?: ((deep?: boolean) => Node) | undefined;
};

export type TableRowLike = {
  readonly cells: ArrayLike<TableCellLike>;
};

export type TableElementLike = {
  readonly rows: ArrayLike<TableRowLike>;
};

const TEXT_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const FILTER_ROW_THRESHOLD = 6;

function extractCellText(cell: TableCellLike): string {
  if (
    typeof cell.querySelector === "function" &&
    typeof cell.cloneNode === "function" &&
    cell.querySelector(".katex") !== null
  ) {
    const clone = cell.cloneNode(true);
    if (clone instanceof Element) {
      for (const katexEl of clone.querySelectorAll(".katex")) {
        const tex = katexEl.querySelector(
          'annotation[encoding="application/x-tex"]',
        );
        katexEl.textContent = tex?.textContent ?? katexEl.textContent;
      }
      return clone.textContent.trim();
    }
  }
  return (cell.textContent ?? "").trim();
}

export function extractTableRows(table: TableElementLike): string[][] {
  return Array.from(table.rows, (row) =>
    Array.from(row.cells, (cell) => extractCellText(cell)),
  );
}

/**
 * Parses currency (`$12.4k`, `-$450.50`), percent (`42.5%`), or plain numeric
 * cells into a finite number for accurate numeric column sorting.
 */
export function parseSortableNumber(raw: string): number | null {
  const cleaned = raw.trim().replaceAll(/[$,%\s]/gu, "");
  if (cleaned === "" || cleaned === "-" || cleaned === "—") return null;
  const suffixMatch = /^([+-]?\d+(?:\.\d+)?)([kKmMbB])?$/u.exec(cleaned);
  if (suffixMatch === null) return null;
  const base = Number(suffixMatch[1]);
  if (!Number.isFinite(base)) return null;
  const mult = suffixMatch[2]?.toLowerCase();
  if (mult === "k") return base * 1000;
  if (mult === "m") return base * 1_000_000;
  if (mult === "b") return base * 1_000_000_000;
  return base;
}

export function compareTableCellValues(
  a: string,
  b: string,
  numericColumn: boolean,
): number {
  if (numericColumn) {
    const na = parseSortableNumber(a);
    const nb = parseSortableNumber(b);
    if (na !== null && nb !== null) return na - nb;
    if (na !== null) return -1;
    if (nb !== null) return 1;
  }
  return TEXT_COLLATOR.compare(a, b);
}

function escapeCsvCell(value: string): string {
  if (
    value.includes(",") ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

export function formatCsv(rows: readonly (readonly string[])[]): string {
  return rows
    .map((row) => row.map((cell) => escapeCsvCell(cell)).join(","))
    .join("\r\n");
}

function escapeTsvCell(value: string): string {
  return value.replaceAll(/\r\n|[\r\n\t]/gu, " ");
}

export function formatTsv(rows: readonly (readonly string[])[]): string {
  return rows
    .map((row) => row.map((cell) => escapeTsvCell(cell)).join("\t"))
    .join("\n");
}

function triggerCsvDownload(csvContent: string, filename = "table.csv"): void {
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

function moveRowToEnd(
  tbody: HTMLTableSectionElement,
  row: HTMLTableRowElement,
): void {
  const moveBefore: unknown = Reflect.get(tbody, "moveBefore");
  if (typeof moveBefore === "function") {
    Reflect.apply(moveBefore, tbody, [row, null]);
    return;
  }
  tbody.append(row);
}

function applyTableRowFilter(
  table: HTMLTableElement | null,
  filterText: string,
): void {
  const tbody = table?.tBodies[0];
  if (tbody === undefined) return;
  const needle = filterText.trim().toLowerCase();
  for (const row of tbody.rows) {
    const shouldHide =
      needle !== "" && !row.textContent.toLowerCase().includes(needle);
    if (shouldHide) row.setAttribute("hidden", "");
    else row.removeAttribute("hidden");
  }
}

function isColumnMostlyNumeric(
  rows: readonly HTMLTableRowElement[],
  colIdx: number,
): boolean {
  let nonEmpty = 0;
  let numeric = 0;
  for (const row of rows) {
    const cell = row.cells[colIdx];
    if (cell === undefined) continue;
    const text = extractCellText(cell);
    if (text === "" || text === "—" || text === "-") continue;
    nonEmpty += 1;
    if (parseSortableNumber(text) !== null) numeric += 1;
  }
  return nonEmpty > 0 && numeric / nonEmpty >= 0.7;
}

function sortTableByColumn(
  headRow: HTMLTableRowElement,
  th: HTMLTableCellElement,
  tbody: HTMLTableSectionElement,
  statusEl: HTMLSpanElement | null,
): void {
  const nextDir =
    th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
  for (const h of headRow.cells) h.removeAttribute("aria-sort");
  th.setAttribute("aria-sort", nextDir);

  const rows = [...tbody.rows];
  const colIdx = th.cellIndex;
  const numericCol = isColumnMostlyNumeric(rows, colIdx);
  const factor = nextDir === "ascending" ? 1 : -1;
  const keyed = rows.map((row) => ({
    row,
    val:
      row.cells[colIdx] === undefined ? "" : extractCellText(row.cells[colIdx]),
  }));
  keyed.sort(
    (a, b) => factor * compareTableCellValues(a.val, b.val, numericCol),
  );
  for (const item of keyed) moveRowToEnd(tbody, item.row);

  if (statusEl !== null) {
    const label = th.textContent.trim() || `Column ${String(colIdx + 1)}`;
    statusEl.textContent = `Sorted by ${label}, ${nextDir}, ${String(keyed.length)} rows`;
  }
}

/**
 * Progressively enhances header cells with semantic `<button type="button">`
 * sort controls and `aria-sort` on the active `<th>` while moving existing
 * `<tr>` elements in place (never rebuilding `<tbody>`).
 */
function attachTableSortControls(
  headRow: HTMLTableRowElement,
  tbody: HTMLTableSectionElement,
  statusRef: RefObject<HTMLSpanElement | null>,
): () => void {
  const cleanups: (() => void)[] = [];

  for (const th of headRow.cells) {
    if (th.tagName !== "TH") continue;
    if (!th.hasAttribute("scope")) th.setAttribute("scope", "col");
    if (th.querySelector("button.iris-sort-btn") !== null) continue;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "iris-sort-btn";
    btn.setAttribute("aria-description", "Sortable");

    const originalNodes = [...th.childNodes];
    const labelSpan = document.createElement("span");
    labelSpan.className = "iris-sort-label";
    for (const child of originalNodes) labelSpan.append(child);

    const glyph = document.createElement("span");
    glyph.className = "iris-sort-glyph";
    glyph.setAttribute("aria-hidden", "true");

    btn.append(labelSpan, glyph);
    th.replaceChildren(btn);

    const onClick = () => {
      sortTableByColumn(headRow, th, tbody, statusRef.current);
    };
    btn.addEventListener("click", onClick);
    cleanups.push(() => {
      btn.removeEventListener("click", onClick);
      th.removeAttribute("aria-sort");
      th.replaceChildren(...originalNodes);
    });
  }

  return () => {
    for (const fn of cleanups) fn();
  };
}

export function MarkdownTableView({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  const tableRef = useRef<HTMLTableElement | null>(null);
  const statusRef = useRef<HTMLSpanElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filterTextRef = useRef("");
  const filterId = useId();
  const [copied, setCopied] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [rowCount, setRowCount] = useState(0);

  const attachWrap = useCallback((el: HTMLDivElement | null) => {
    if (el === null) return;
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const attachTable = useCallback(
    (table: HTMLTableElement | null) => {
      tableRef.current = table;
      if (table === null || children === null || children === undefined) {
        return;
      }
      applyTableRowFilter(table, filterTextRef.current);
      const tbody = table.tBodies[0];
      const headRow = table.tHead?.rows[0];
      if (tbody === undefined || headRow === undefined) {
        return () => {
          tableRef.current = null;
        };
      }
      setRowCount(tbody.rows.length);
      const cleanupSort =
        tbody.rows.length < 2
          ? undefined
          : attachTableSortControls(headRow, tbody, statusRef);
      return () => {
        cleanupSort?.();
        tableRef.current = null;
      };
    },
    [children],
  );

  const handleCopyTsv = async () => {
    const table = tableRef.current;
    if (table === null) return;
    const tsv = formatTsv(extractTableRows(table));
    if (tsv === "") return;
    try {
      await navigator.clipboard.writeText(tsv);
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1500);
    } catch {
      setCopied(false);
    }
  };

  const handleDownloadCsv = () => {
    const table = tableRef.current;
    if (table === null) return;
    const csv = formatCsv(extractTableRows(table));
    if (csv === "") return;
    triggerCsvDownload(csv, "table.csv");
  };

  return (
    <div ref={attachWrap} className="iris-table-wrap">
      <div className="iris-table-head-bar">
        {rowCount >= FILTER_ROW_THRESHOLD ? (
          <label className="iris-table-filter" htmlFor={filterId}>
            <Search size={12} aria-hidden="true" />
            <input
              id={filterId}
              type="search"
              className="iris-table-filter-input"
              placeholder={`Filter ${String(rowCount)} rows…`}
              aria-label="Filter table rows"
              value={filterText}
              onChange={(e) => {
                const next = e.target.value;
                filterTextRef.current = next;
                setFilterText(next);
                applyTableRowFilter(tableRef.current, next);
              }}
            />
          </label>
        ) : (
          <span />
        )}
        <div
          className="iris-table-actions"
          role="toolbar"
          aria-label="Table export actions"
        >
          <button
            type="button"
            className="iris-table-action-btn"
            aria-label={copied ? "Copied table as TSV" : "Copy table as TSV"}
            data-iris-tooltip={copied ? "Copied TSV" : "Copy as TSV"}
            onClick={() => {
              void handleCopyTsv();
            }}
          >
            {copied ? (
              <Check size={13} aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          <button
            type="button"
            className="iris-table-action-btn"
            aria-label="Download table as CSV"
            data-iris-tooltip="Download CSV"
            onClick={handleDownloadCsv}
          >
            <Download size={13} aria-hidden="true" />
            <span>CSV</span>
          </button>
        </div>
      </div>
      <span ref={statusRef} className="visually-hidden" role="status" />
      <div
        className="iris-table-scroll"
        role="region"
        aria-label="Data table"
        tabIndex={0}
      >
        <table ref={attachTable} className="iris-md-table">
          {children}
        </table>
      </div>
    </div>
  );
}
