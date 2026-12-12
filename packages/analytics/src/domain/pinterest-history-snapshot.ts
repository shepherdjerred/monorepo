import { createHash } from "node:crypto";

/** HogQL values must be converted to strings before JSON decoding to avoid
 * losing precision, while retaining NULL separately from zero or empty text. */
export type HistoricalPinterestValue = string | null;

export type HistoricalPinterestRow = readonly HistoricalPinterestValue[];

export type PinterestHistorySnapshot = {
  readonly columns: readonly string[];
  readonly columnTypes: readonly string[];
  readonly rows: readonly HistoricalPinterestRow[];
  readonly rowCount: number;
  readonly contentSha256: string;
};

type SnapshotInput = {
  readonly columns: readonly string[];
  readonly columnTypes: readonly string[];
  readonly rows: readonly HistoricalPinterestRow[];
  readonly expectedCount: number;
};

function validSourceColumns(input: SnapshotInput): boolean {
  return (
    input.columns.length > 0 &&
    input.columnTypes.length === input.columns.length &&
    input.columnTypes.every((type) => type.trim().length > 0) &&
    new Set(input.columns).size === input.columns.length &&
    input.columns.every((column) => /^[a-z][a-z0-9_]*$/u.test(column))
  );
}

function finishSnapshot(
  input: SnapshotInput,
  contentSha256: string,
): PinterestHistorySnapshot {
  return {
    columns: [...input.columns],
    columnTypes: [...input.columnTypes],
    rows: input.rows.map((row) => [...row]),
    rowCount: input.rows.length,
    contentSha256,
  };
}

export function validatePinterestHistoryWindow(
  start: string,
  end: string,
): void {
  for (const day of [start, end]) {
    const time = Date.parse(`${day}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/u.test(day) ||
      Number.isNaN(time) ||
      new Date(time).toISOString().slice(0, 10) !== day
    ) {
      throw new Error("invalid Pinterest history window");
    }
  }
  if (start >= end) throw new Error("invalid Pinterest history window");
}

/**
 * Validate a complete set of source rows before it can become an archive.
 * The caller must obtain `expectedCount` independently from the same source
 * window. Matching counts and a digest do not prove source immutability.
 */
export function createPinterestHistorySnapshot(
  input: SnapshotInput,
): PinterestHistorySnapshot {
  if (!Number.isSafeInteger(input.expectedCount) || input.expectedCount < 0) {
    throw new Error("invalid source row count");
  }
  if (input.rows.length !== input.expectedCount) {
    throw new Error("source row count does not match extracted rows");
  }
  if (!validSourceColumns(input)) {
    throw new Error("invalid source columns");
  }
  const dayIndex = input.columns.indexOf("date");
  const campaignIndex = input.columns.indexOf("campaign_id");
  if (dayIndex === -1 || campaignIndex === -1) {
    throw new Error("source key columns are missing");
  }

  const hash = createHash("sha256");
  hash.update(`${JSON.stringify([input.columns, input.columnTypes])}\n`);
  let previousKey: string | undefined;
  for (const row of input.rows) {
    if (
      row.length !== input.columns.length ||
      row.some((value) => value !== null && typeof value !== "string")
    ) {
      throw new Error("invalid source row");
    }
    const day = row[dayIndex];
    const campaign = row[campaignIndex];
    if (
      typeof day !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(day) ||
      Number.isNaN(Date.parse(`${day}T00:00:00Z`)) ||
      new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day ||
      typeof campaign !== "string" ||
      !/^\d+$/u.test(campaign)
    ) {
      throw new Error("invalid source row key");
    }
    const key = `${day}\u0000${campaign}`;
    if (previousKey !== undefined && key <= previousKey) {
      throw new Error("duplicate or unordered source row key");
    }
    previousKey = key;
    hash.update(`${JSON.stringify(row)}\n`);
  }

  return finishSnapshot(input, hash.digest("hex"));
}

/** Campaign dimensions use their own key and do not have an invented date. */
export function createPinterestCampaignSnapshot(
  input: SnapshotInput,
): PinterestHistorySnapshot {
  if (
    !Number.isSafeInteger(input.expectedCount) ||
    input.expectedCount < 0 ||
    input.rows.length !== input.expectedCount
  ) {
    throw new Error("invalid campaign source count");
  }
  if (!validSourceColumns(input)) {
    throw new Error("invalid campaign source columns");
  }
  const idIndex = input.columns.indexOf("id");
  if (idIndex === -1) throw new Error("campaign source key missing");
  const hash = createHash("sha256");
  hash.update(`${JSON.stringify([input.columns, input.columnTypes])}\n`);
  let previous: string | undefined;
  for (const row of input.rows) {
    if (
      row.length !== input.columns.length ||
      row.some((value) => value !== null && typeof value !== "string")
    )
      throw new Error("invalid campaign source row");
    const id = row[idIndex];
    if (
      typeof id !== "string" ||
      !/^\d+$/u.test(id) ||
      (previous !== undefined && id <= previous)
    )
      throw new Error("invalid or unordered campaign key");
    previous = id;
    hash.update(`${JSON.stringify(row)}\n`);
  }
  return finishSnapshot(input, hash.digest("hex"));
}
