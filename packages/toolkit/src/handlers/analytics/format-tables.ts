/** Shared Markdown table, CSV, and scalar formatters for `toolkit analytics`. */

export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

export function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatUsd(amount: number | null): string {
  return amount === null ? "—" : `$${amount.toFixed(2)}`;
}

export function formatMs(ms: number | null): string {
  if (ms === null) return "—";
  return ms >= 1000
    ? `${(ms / 1000).toFixed(2)}s`
    : `${String(Math.round(ms))}ms`;
}

export function formatCls(cls: number | null): string {
  return cls === null ? "—" : cls.toFixed(3);
}

export function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

function escapeMarkdownCell(text: string): string {
  return text.replaceAll("|", String.raw`\|`).replaceAll(/\r?\n/gu, " ");
}

export function renderMarkdownTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  if (headers.length === 0) return "";
  const headerLine = `| ${headers.map((cell) => escapeMarkdownCell(cell)).join(" | ")} |`;
  const sepLine = `| ${headers.map(() => "---").join(" | ")} |`;
  const bodyLines = rows.map(
    (row) => `| ${row.map((cell) => escapeMarkdownCell(cell)).join(" | ")} |`,
  );
  return [headerLine, sepLine, ...bodyLines].join("\n");
}

function escapeCsvField(raw: string): string {
  return /[",\n\r]/u.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw;
}

export function renderCsv(
  columns: readonly string[],
  rows: readonly Readonly<Record<string, unknown>>[],
): string {
  if (columns.length === 0) return "";
  const header = columns.map((col) => escapeCsvField(col)).join(",");
  const lines = rows.map((row) =>
    columns
      .map((col) => {
        const value = row[col];
        if (value === null || value === undefined) return "";
        if (typeof value === "string") return escapeCsvField(value);
        if (typeof value === "number" || typeof value === "boolean") {
          return String(value);
        }
        return escapeCsvField(JSON.stringify(value));
      })
      .join(","),
  );
  return [header, ...lines].join("\n");
}

export function formatShortTimestamp(iso: string): string {
  return iso.replace("T", " ").replace(/\.\d+Z$/u, "Z");
}
