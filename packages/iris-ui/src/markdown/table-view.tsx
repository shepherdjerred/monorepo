import { Check, Copy, Download } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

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

export function MarkdownTableView({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  const tableRef = useRef<HTMLTableElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    },
    [],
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
      // Clipboard API may be unavailable or denied in this context.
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
    <div className="iris-table-wrap">
      <div className="iris-table-head-bar">
        <div
          className="iris-table-actions"
          role="toolbar"
          aria-label="Table export actions"
        >
          <button
            type="button"
            className="iris-table-action-btn"
            aria-label={copied ? "Copied table as TSV" : "Copy table as TSV"}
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
            onClick={handleDownloadCsv}
          >
            <Download size={13} aria-hidden="true" />
            <span>CSV</span>
          </button>
        </div>
      </div>
      <div
        className="iris-table-scroll"
        role="region"
        aria-label="Data table"
        tabIndex={0}
      >
        <table ref={tableRef} className="iris-md-table">
          {children}
        </table>
      </div>
    </div>
  );
}
