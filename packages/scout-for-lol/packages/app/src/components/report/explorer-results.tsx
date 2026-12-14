import { Button } from "@scout-for-lol/design-system/components/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scout-for-lol/design-system/components/table";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

function keyedExplorerRows(result: RouterOutputs["report"]["browseData"]): {
  key: string;
  row: RouterOutputs["report"]["browseData"]["rows"][number];
}[] {
  const seen = new Map<string, number>();
  return result.rows.map((row) => {
    const base = result.columns
      .map((column) => `${column.id}=${String(row[column.id] ?? "")}`)
      .join("|");
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: count === 1 ? base : `${base}#${String(count)}`, row };
  });
}

export function ExplorerResults(props: {
  result: RouterOutputs["report"]["browseData"];
  cursor: number;
  pageSize: number;
  isFetching: boolean;
  onCursor: (cursor: number) => void;
}) {
  const { result, ...pagination } = props;
  const rows = keyedExplorerRows(result);
  return (
    <>
      <div className="overflow-x-auto rounded-md border border-border">
        <Table>
          <caption className="sr-only">Report data rows</caption>
          <TableHeader>
            <TableRow>
              {result.columns.map((column) => (
                <TableHead key={column.id}>{column.label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ key, row }) => (
              <TableRow key={key}>
                {result.columns.map((column) => (
                  <TableCell key={column.id} className="whitespace-nowrap">
                    {formatExplorerValue(row[column.id], column.type)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ExplorerPagination {...pagination} nextCursor={result.nextCursor} />
    </>
  );
}

function ExplorerPagination(props: {
  cursor: number;
  pageSize: number;
  nextCursor: number | null;
  isFetching: boolean;
  onCursor: (cursor: number) => void;
}) {
  // Disable while fetching. Placeholder data has a cursor for the old query.
  const { cursor, pageSize, nextCursor, isFetching, onCursor } = props;
  return (
    <div className="flex justify-between">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={cursor === 0 || isFetching}
        onClick={() => {
          onCursor(Math.max(0, cursor - pageSize));
        }}
      >
        Previous
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={nextCursor === null || isFetching}
        onClick={() => {
          if (nextCursor !== null) {
            onCursor(nextCursor);
          }
        }}
      >
        Next
      </Button>
    </div>
  );
}

function formatExplorerValue(
  value: string | number | boolean | null | undefined,
  type: string,
): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return value.toLocaleString();
  // Parse timestamps only when the schema marks the column as one. A tagline
  // such as "2026" is Date-parseable but is still a literal string.
  if (type === "timestamp") {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toLocaleString();
  }
  return value;
}
