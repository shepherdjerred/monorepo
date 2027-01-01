import { Search } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { parseDelimitedTable } from "#src/features/workbench/scratch-files-helpers.ts";

const CSV_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

function parseCsvSortNum(raw: string): number | null {
  const cleaned = raw.trim().replaceAll(/[$,%\s]/gu, "");
  if (cleaned === "" || cleaned === "-" || cleaned === "—") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function ScratchCsvTable({
  relativePath,
  content,
}: {
  readonly relativePath: string;
  readonly content: string;
}) {
  const filterId = useId();
  const [filterText, setFilterText] = useState("");
  const [sortState, setSortState] = useState<{
    readonly colIdx: number;
    readonly dir: "ascending" | "descending";
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState("");

  const delimiter = relativePath.toLowerCase().endsWith(".tsv") ? "\t" : ",";
  const parsed = useMemo(
    () => parseDelimitedTable(content, delimiter),
    [content, delimiter],
  );

  const visibleRows = useMemo(() => {
    if (parsed === null) return [];
    const needle = filterText.trim().toLowerCase();
    const filtered =
      needle === ""
        ? parsed.rows
        : parsed.rows.filter((row) =>
            row.cells.some((cell) => cell.toLowerCase().includes(needle)),
          );
    if (sortState === null) return filtered;
    const { colIdx, dir } = sortState;
    const factor = dir === "ascending" ? 1 : -1;
    let nonEmpty = 0;
    let numeric = 0;
    for (const row of filtered) {
      const val = (row.cells[colIdx] ?? "").trim();
      if (val === "" || val === "-" || val === "—") continue;
      nonEmpty += 1;
      if (parseCsvSortNum(val) !== null) numeric += 1;
    }
    const numericCol = nonEmpty > 0 && numeric / nonEmpty >= 0.7;
    return filtered.toSorted((a, b) => {
      const av = a.cells[colIdx] ?? "";
      const bv = b.cells[colIdx] ?? "";
      if (numericCol) {
        const na = parseCsvSortNum(av);
        const nb = parseCsvSortNum(bv);
        if (na !== null && nb !== null) return factor * (na - nb);
        if (na !== null) return -factor;
        if (nb !== null) return factor;
      }
      return factor * CSV_COLLATOR.compare(av, bv);
    });
  }, [parsed, filterText, sortState]);

  if (parsed === null) {
    return (
      <pre className="iris-tool-pre iris-scratch-pre" tabIndex={0}>
        <code>{content}</code>
      </pre>
    );
  }

  return (
    <div className="iris-scratch-table-wrap">
      {parsed.truncatedRows ? (
        <div className="iris-status-banner" style={{ marginBottom: "0.4rem" }}>
          Showing first {String(parsed.rows.length)} rows — download for the
          full file.
        </div>
      ) : null}
      {parsed.rows.length >= 6 ? (
        <div className="iris-table-head-bar" style={{ marginBottom: "0.4rem" }}>
          <label className="iris-table-filter" htmlFor={filterId}>
            <Search size={12} aria-hidden="true" />
            <input
              id={filterId}
              type="search"
              className="iris-table-filter-input"
              placeholder={`Filter ${String(parsed.rows.length)} rows…`}
              aria-label="Filter CSV rows"
              value={filterText}
              onChange={(e) => {
                setFilterText(e.target.value);
              }}
            />
          </label>
          <span className="iris-message-meta">
            {String(visibleRows.length)} / {String(parsed.rows.length)} rows
          </span>
        </div>
      ) : null}
      <span className="visually-hidden" role="status">
        {statusMessage}
      </span>
      <table className="iris-scratch-table">
        <thead>
          <tr>
            {parsed.headers.map((header, colIdx) => {
              const ariaSort =
                sortState?.colIdx === colIdx ? sortState.dir : undefined;
              return (
                <th key={header.id} scope="col" aria-sort={ariaSort}>
                  <button
                    type="button"
                    className="iris-sort-btn"
                    aria-description="Sortable"
                    onClick={() => {
                      const nextDir =
                        sortState?.colIdx === colIdx &&
                        sortState.dir === "ascending"
                          ? "descending"
                          : "ascending";
                      setSortState({ colIdx, dir: nextDir });
                      setStatusMessage(
                        `Sorted by ${header.label}, ${nextDir}, ${String(visibleRows.length)} rows`,
                      );
                    }}
                  >
                    <span className="iris-sort-label">{header.label}</span>
                    <span className="iris-sort-glyph" aria-hidden="true" />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((row) => (
            <tr key={row.id}>
              {parsed.headers.map((col, colIndex) => (
                <td key={`${row.id}-${col.id}`}>{row.cells[colIndex] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
