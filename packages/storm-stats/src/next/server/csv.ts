export type CsvValue = string | number | null;

function cell(value: CsvValue): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  // A leading quote keeps a spreadsheet from running a name as a formula.
  const safe = /^\s*[=+@-]/u.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function toCsv(rows: readonly (readonly CsvValue[])[]): string {
  return rows
    .map((row) => row.map((value) => cell(value)).join(","))
    .join("\r\n");
}

export function downloadCsv(
  name: string,
  rows: readonly (readonly CsvValue[])[],
): void {
  const href = URL.createObjectURL(
    new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = href;
  link.download = `storm-${name}.csv`;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(href);
  }, 1000);
}
