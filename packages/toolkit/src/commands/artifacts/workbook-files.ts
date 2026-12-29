import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  newWorkbook,
  WorkbookSchema,
  type Workbook,
} from "@shepherdjerred/artifacts/workbook";
import { usageError } from "#lib/artifacts/errors.ts";
import { readTextFile } from "./files.ts";
import type { Runtime } from "./runtime.ts";

export function workbookFormat(file: string): "csv" | "xlsx" {
  switch (path.extname(file).toLowerCase()) {
    case ".csv":
      return "csv";
    case ".xlsx":
      return "xlsx";
    default:
      throw usageError("Choose a .csv or .xlsx file.");
  }
}

export async function readWorkbookJson(
  runtime: Runtime,
  file: string,
): Promise<unknown> {
  const text = await readTextFile(runtime, file, "Workbook input");
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    throw usageError(`Workbook input ${file} is not valid JSON.`);
  }
}

function seedSheetIds(workbook: Workbook, key: string): Workbook {
  // Retrying a create must send the same IDs even for blank or imported sheets.
  return {
    sheets: workbook.sheets.map((sheet, index) => {
      const hash = createHash("sha256")
        .update(`artifacts-workbook-sheets:${key}:${String(index)}`)
        .digest("hex");
      const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
      return { ...sheet, id };
    }),
  };
}

async function readImportedWorkbook(file: string, idempotencyKey: string) {
  const sourceFormat = workbookFormat(file);
  const source = Bun.file(file);
  if (!(await source.exists()))
    throw usageError(`Workbook source ${file} does not exist.`);
  const { importWorkbook, MAX_WORKBOOK_SOURCE_BYTES } =
    await import("@shepherdjerred/artifacts/workbook-io");
  if (source.size > MAX_WORKBOOK_SOURCE_BYTES)
    throw usageError(
      `Workbook source exceeds ${String(MAX_WORKBOOK_SOURCE_BYTES)} bytes.`,
    );
  const { workbook, warnings } = await importWorkbook(
    await source.bytes(),
    sourceFormat,
  );
  return { workbook: seedSheetIds(workbook, idempotencyKey), warnings };
}

export async function readWorkbookSeed(
  runtime: Runtime,
  command: "create" | "import",
  file: string | undefined,
  idempotencyKey: string,
): Promise<{ workbook: Workbook; warnings: string[] }> {
  if (command === "import") {
    if (file === undefined)
      throw usageError("Pass a .csv or .xlsx file to workbook import.");
    return readImportedWorkbook(file, idempotencyKey);
  }
  const workbook =
    file === undefined
      ? seedSheetIds(newWorkbook(), idempotencyKey)
      : WorkbookSchema.parse(await readWorkbookJson(runtime, file));
  return { workbook, warnings: [] };
}

export async function writeWorkbookFile(
  file: string,
  workbook: Workbook,
  format: "csv" | "xlsx",
  sheet: string | undefined,
): Promise<void> {
  const { exportWorkbook } =
    await import("@shepherdjerred/artifacts/workbook-io");
  const bytes = await exportWorkbook(workbook, format, sheet);
  await writeFile(file, bytes, { flag: "wx" });
}
