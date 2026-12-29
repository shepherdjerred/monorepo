import type { QueryOutcome } from "@shepherdjerred/loaded";
import {
  MAX_SPREADSHEET_BYTES,
  parseCsv,
  spreadsheetLimit,
  SpreadsheetPreviewError,
  type Sheet,
  type SpreadsheetFormat,
} from "#shared/spreadsheet-data.ts";
import { parseXlsx } from "./xlsx.ts";

async function readSpreadsheet(response: Response): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("Spreadsheet response was empty.");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > MAX_SPREADSHEET_BYTES) {
        await reader.cancel();
        spreadsheetLimit();
      }
      parts.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

export async function fetchSpreadsheet(
  href: string,
  format: SpreadsheetFormat,
  signal: AbortSignal,
): Promise<QueryOutcome<readonly Sheet[]>> {
  const response = await fetch(href, { signal, referrerPolicy: "no-referrer" });
  if (!response.ok) {
    const error = new Error(
      `Could not load the spreadsheet (${String(response.status)}).`,
    );
    if (
      response.status === 401 ||
      response.status === 403 ||
      response.status === 404
    ) {
      return { kind: "unavailable", error };
    }
    throw error;
  }
  try {
    const bytes = await readSpreadsheet(response);
    signal.throwIfAborted();
    const sheets = format === "csv" ? parseCsv(bytes) : parseXlsx(bytes);
    return { kind: "data", value: sheets };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SpreadsheetPreviewError)
      return { kind: "unavailable", error };
    return {
      kind: "unavailable",
      error: new Error("This spreadsheet could not be read."),
    };
  }
}
