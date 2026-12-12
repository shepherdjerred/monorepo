import { z } from "zod";
import {
  createPinterestHistorySnapshot,
  createPinterestCampaignSnapshot,
  validatePinterestHistoryWindow,
  type PinterestHistorySnapshot,
  type HistoricalPinterestRow,
} from "#domain/pinterest-history-snapshot.ts";

const TABLE = "pinterestads.campaign_analytics";
const CAMPAIGNS = "pinterestads.campaigns";
const PAGE_SIZE = 1000;
const MAX_ROWS = 100_000;
const ResponseSchema = z.object({
  columns: z.array(z.string()),
  results: z.array(z.array(z.unknown())),
});
const RowSchema = z.array(z.union([z.string(), z.null()]));

type Query = (query: string) => Promise<z.infer<typeof ResponseSchema>>;

function validDay(day: string): boolean {
  const time = Date.parse(`${day}T00:00:00Z`);
  return (
    /^\d{4}-\d{2}-\d{2}$/u.test(day) &&
    !Number.isNaN(time) &&
    new Date(time).toISOString().slice(0, 10) === day
  );
}

function whereWindow(start: string, end: string): string {
  validatePinterestHistoryWindow(start, end);
  return `date >= '${start}' AND date < '${end}'`;
}

function validateColumns(columns: readonly string[]): void {
  if (
    columns.length === 0 ||
    new Set(columns).size !== columns.length ||
    columns.some((column) => !/^[a-z][a-z0-9_]*$/u.test(column)) ||
    !columns.includes("date") ||
    !columns.includes("campaign_id")
  ) {
    throw new Error("invalid Pinterest warehouse columns");
  }
}

async function sourceCount(
  query: Query,
  where: string,
  table = TABLE,
): Promise<number> {
  const result = await query(
    `SELECT count() AS row_count FROM ${table} WHERE ${where}`,
  );
  const value = result.results[0]?.[0];
  const count =
    typeof value === "string" && /^\d+$/u.test(value) ? Number(value) : value;
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > MAX_ROWS
  ) {
    throw new Error("invalid or oversized Pinterest source count");
  }
  return count;
}

async function readCampaignRows(options: {
  readonly query: Query;
  readonly columns: readonly string[];
  readonly columnTypes: readonly string[];
  readonly expectedCount: number;
}): Promise<PinterestHistorySnapshot> {
  const { query, columns, columnTypes, expectedCount } = options;
  const idIndex = columns.indexOf("id");
  const projection = columns
    .map(
      (column) =>
        `if(isNull(${column}), NULL, toString(${column})) AS ${column}`,
    )
    .join(", ");
  const rows: HistoricalPinterestRow[] = [];
  let cursor = "";
  while (rows.length < expectedCount) {
    const page = await query(
      `SELECT ${projection} FROM ${CAMPAIGNS} WHERE 1=1${cursor} ORDER BY id ASC LIMIT ${String(PAGE_SIZE)}`,
    );
    if (
      JSON.stringify(page.columns) !== JSON.stringify(columns) ||
      page.results.length === 0 ||
      page.results.length > PAGE_SIZE
    )
      throw new Error("invalid or incomplete Pinterest campaigns page");
    const parsed = z.array(RowSchema).parse(page.results);
    rows.push(...parsed);
    if (rows.length > expectedCount)
      throw new Error("Pinterest campaigns exceeded expected count");
    const id = parsed.at(-1)?.[idIndex];
    if (typeof id !== "string" || !/^\d+$/u.test(id))
      throw new Error("invalid Pinterest campaign cursor");
    cursor = ` AND id > '${id}'`;
  }
  return createPinterestCampaignSnapshot({
    columns,
    columnTypes,
    rows,
    expectedCount,
  });
}

/** Capture source dimensions separately from dated metrics, with independent counts. */
export async function readStablePinterestCampaigns(
  query: Query,
): Promise<PinterestHistorySnapshot> {
  const initialSchema = await query(`SELECT * FROM ${CAMPAIGNS} LIMIT 0`);
  const columns = initialSchema.columns;
  if (
    columns.length === 0 ||
    new Set(columns).size !== columns.length ||
    columns.some((column) => !/^[a-z][a-z0-9_]*$/u.test(column)) ||
    !columns.includes("id")
  )
    throw new Error("invalid Pinterest campaign columns");
  const columnTypes = await readColumnTypes(query, CAMPAIGNS, columns);
  if ((await sourceCount(query, "isNull(id)", CAMPAIGNS)) !== 0)
    throw new Error("Pinterest source contains campaigns without IDs");
  const firstCount = await sourceCount(query, "1=1", CAMPAIGNS);
  const first = await readCampaignRows({
    query,
    columns,
    columnTypes,
    expectedCount: firstCount,
  });
  const secondCount = await sourceCount(query, "1=1", CAMPAIGNS);
  const second = await readCampaignRows({
    query,
    columns,
    columnTypes,
    expectedCount: secondCount,
  });
  const finalSchema = await query(`SELECT * FROM ${CAMPAIGNS} LIMIT 0`);
  const finalTypes = await readColumnTypes(query, CAMPAIGNS, columns);
  const finalMissingIds = await sourceCount(query, "isNull(id)", CAMPAIGNS);
  if (
    finalMissingIds !== 0 ||
    first.contentSha256 !== second.contentSha256 ||
    first.rowCount !== second.rowCount ||
    JSON.stringify(columns) !== JSON.stringify(finalSchema.columns) ||
    JSON.stringify(columnTypes) !== JSON.stringify(finalTypes)
  )
    throw new Error("Pinterest campaigns changed during extraction");
  return first;
}

async function readRows(options: {
  readonly query: Query;
  readonly where: string;
  readonly columns: readonly string[];
  readonly columnTypes: readonly string[];
  readonly expectedCount: number;
}): Promise<PinterestHistorySnapshot> {
  const { query, where, columns, columnTypes, expectedCount } = options;
  const dayIndex = columns.indexOf("date");
  const campaignIndex = columns.indexOf("campaign_id");
  const projection = columns
    .map(
      (column) =>
        `if(isNull(${column}), NULL, toString(${column})) AS ${column}`,
    )
    .join(", ");
  const rows: HistoricalPinterestRow[] = [];
  let cursor = "";
  while (rows.length < expectedCount) {
    const page = await query(
      `SELECT ${projection} FROM ${TABLE} WHERE ${where}${cursor} ORDER BY date ASC, campaign_id ASC LIMIT ${String(PAGE_SIZE)}`,
    );
    if (
      JSON.stringify(page.columns) !== JSON.stringify(columns) ||
      page.results.length === 0 ||
      page.results.length > PAGE_SIZE
    ) {
      throw new Error("invalid or incomplete Pinterest source page");
    }
    const parsed = z.array(RowSchema).parse(page.results);
    rows.push(...parsed);
    if (rows.length > expectedCount)
      throw new Error("Pinterest source exceeded expected count");
    const last = parsed.at(-1);
    const day = last?.[dayIndex];
    const campaign = last?.[campaignIndex];
    if (
      typeof day !== "string" ||
      !validDay(day) ||
      typeof campaign !== "string" ||
      !/^\d+$/u.test(campaign)
    ) {
      throw new Error("invalid Pinterest source cursor");
    }
    cursor = ` AND (date > '${day}' OR (date = '${day}' AND campaign_id > '${campaign}'))`;
  }
  return createPinterestHistorySnapshot({
    columns,
    columnTypes,
    rows,
    expectedCount,
  });
}

async function readColumnTypes(
  query: Query,
  table: string,
  columns: readonly string[],
): Promise<string[]> {
  const projection = columns
    .map((column) => `toTypeName(${column}) AS ${column}`)
    .join(", ");
  const response = await query(`SELECT ${projection} FROM ${table} LIMIT 1`);
  if (
    JSON.stringify(response.columns) !== JSON.stringify(columns) ||
    response.results.length !== 1
  ) {
    throw new Error("Pinterest source type metadata unavailable");
  }
  const types = z.array(z.string().min(1)).parse(response.results[0]);
  if (types.length !== columns.length)
    throw new Error("Pinterest source type metadata invalid");
  return types;
}

/** Two matching reads detect changes during extraction, but are not a source transaction. */
export async function readStablePinterestHistory(options: {
  readonly query: Query;
  readonly start: string;
  readonly end: string;
}): Promise<PinterestHistorySnapshot> {
  const where = whereWindow(options.start, options.end);
  const initialSchema = await options.query(`SELECT * FROM ${TABLE} LIMIT 0`);
  const columns = initialSchema.columns;
  validateColumns(columns);
  const columnTypes = await readColumnTypes(options.query, TABLE, columns);
  if ((await sourceCount(options.query, "isNull(date)")) !== 0) {
    throw new Error("Pinterest source contains rows without dates");
  }
  const firstCount = await sourceCount(options.query, where);
  const first = await readRows({
    query: options.query,
    where,
    columns,
    columnTypes,
    expectedCount: firstCount,
  });
  const dayIndex = columns.indexOf("date");
  if (
    first.rows.some((row) => {
      const day = row[dayIndex];
      return (
        typeof day !== "string" || day < options.start || day >= options.end
      );
    })
  )
    throw new Error("Pinterest source row outside window");
  const secondCount = await sourceCount(options.query, where);
  const second = await readRows({
    query: options.query,
    where,
    columns,
    columnTypes,
    expectedCount: secondCount,
  });
  const finalSchema = await options.query(`SELECT * FROM ${TABLE} LIMIT 0`);
  const finalColumns = finalSchema.columns;
  const finalTypes = await readColumnTypes(options.query, TABLE, columns);
  const finalMissingDates = await sourceCount(options.query, "isNull(date)");
  if (
    finalMissingDates !== 0 ||
    first.contentSha256 !== second.contentSha256 ||
    first.rowCount !== second.rowCount ||
    JSON.stringify(columnTypes) !== JSON.stringify(finalTypes) ||
    JSON.stringify(columns) !== JSON.stringify(finalColumns)
  ) {
    throw new Error("Pinterest source changed during extraction");
  }
  return first;
}

export function createPinterestHistoryQuery(options: {
  readonly apiKey: string;
  readonly projectId: number;
  readonly fetchFn?: typeof fetch;
}): Query {
  if (
    !Number.isSafeInteger(options.projectId) ||
    options.projectId < 1 ||
    options.apiKey.trim() === ""
  ) {
    throw new Error("invalid PostHog query configuration");
  }
  const fetchFn = options.fetchFn ?? fetch;
  return async (query) => {
    const response = await fetchFn(
      `https://us.posthog.com/api/projects/${String(options.projectId)}/query`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok)
      throw new Error(
        `PostHog query failed with HTTP ${String(response.status)}`,
      );
    return ResponseSchema.parse(await response.json());
  };
}
