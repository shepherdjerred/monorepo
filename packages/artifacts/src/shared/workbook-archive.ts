import { Unzip, UnzipInflate } from "fflate";
import {
  spreadsheetLimit,
  SpreadsheetPreviewError,
} from "./spreadsheet-data.ts";

const MAX_EXPANDED_BYTES = 16 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 512;
const ZIP_CHUNK_BYTES = 4 * 1024;

export function workbookUnreadable(): never {
  throw new SpreadsheetPreviewError("This Excel workbook could not be read.");
}

function xmlDecoder(data: Uint8Array): TextDecoder {
  const bom =
    data[0] === 0xff && data[1] === 0xfe
      ? "utf-16le"
      : data[0] === 0xfe && data[1] === 0xff
        ? "utf-16be"
        : "utf8";
  return new TextDecoder(bom, { fatal: true });
}

/** Use actual streamed byte counts, including entries with ZIP data descriptors. */
export function workbookArchive(bytes: Uint8Array): Map<string, string> {
  const seen = new Set<string>();
  const files = new Map<string, string>();
  let expanded = 0;
  const unzip = new Unzip((entry) => {
    if (seen.size >= MAX_ARCHIVE_ENTRIES) spreadsheetLimit();
    if (seen.has(entry.name)) workbookUnreadable();
    seen.add(entry.name);
    if ((entry.originalSize ?? 0) > MAX_EXPANDED_BYTES - expanded)
      spreadsheetLimit();
    const isWorkbookXml =
      entry.name.startsWith("xl/") &&
      (entry.name.endsWith(".xml") || entry.name.endsWith(".rels"));
    let entrySize = 0;
    const parts: Uint8Array[] = [];
    entry.ondata = (error, data, final) => {
      if (error instanceof SpreadsheetPreviewError) throw error;
      if (error !== null) workbookUnreadable();
      expanded += data.length;
      entrySize += data.length;
      if (expanded > MAX_EXPANDED_BYTES) spreadsheetLimit();
      if (isWorkbookXml) parts.push(data);
      if (!final) return;
      if (entry.originalSize !== undefined && entry.originalSize !== entrySize)
        workbookUnreadable();
      if (!isWorkbookXml) return;
      const complete = new Uint8Array(entrySize);
      let offset = 0;
      for (const part of parts) {
        complete.set(part, offset);
        offset += part.length;
      }
      files.set(entry.name, xmlDecoder(complete).decode(complete));
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  for (let offset = 0; offset < bytes.length; offset += ZIP_CHUNK_BYTES) {
    const end = Math.min(offset + ZIP_CHUNK_BYTES, bytes.length);
    unzip.push(bytes.subarray(offset, end), end === bytes.length);
  }
  return files;
}
