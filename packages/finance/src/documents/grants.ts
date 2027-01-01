import { z } from "zod";
import type { Grant, DocumentRecords } from "./records.ts";
import { statementDate } from "./text.ts";
import { DocumentParseError, type DocumentContent } from "./types.ts";

const count = z
  .string()
  .regex(/^\d+$/u)
  .transform(Number)
  .pipe(z.int().nonnegative());
const money = z
  .string()
  .regex(/^\d+(?:\.\d{1,2})?$/u)
  .transform((s) => {
    const [whole = "", fraction = ""] = s.split(".");
    return BigInt(`${whole}${fraction.padEnd(2, "0")}`);
  });
const date = z
  .string()
  .transform((s) => statementDate(s.replaceAll("-", "/")))
  .pipe(z.iso.date());
const grantRow = z.tuple([
  date,
  z.string().min(1),
  z.literal("RSU"),
  z.string(),
  count,
  money,
  z.literal("Withhold Shares"),
  z.literal("Accepted"),
  z.string().min(1),
  count,
  count,
  z.literal("0"),
]);

function inconsistent(): never {
  throw new DocumentParseError(
    "inconsistent_figures",
    "The award totals disagree with the vesting schedule",
  );
}

function appendVest(row: string[], current: Grant | undefined) {
  if (
    row[1] === undefined ||
    row[1] === "" ||
    row[1] === "Vesting Schedule" ||
    row[1] === "Vest Date"
  )
    return;
  const vestDate = date.safeParse(row[1]).data;
  const shares = count.safeParse(row[2]).data;
  if (
    current === undefined ||
    vestDate === undefined ||
    shares === undefined ||
    shares === 0
  )
    inconsistent();
  current.schedule.push({ date: vestDate, shares });
}

function validate(grant: Grant, total: number) {
  const { schedule, asOf, unvested } = grant;
  schedule.sort((a, b) => a.date.localeCompare(b.date));
  if (
    new Set(schedule.map((s) => s.date)).size !== schedule.length ||
    schedule.some((s) => s.date < grant.grantDate) ||
    schedule.reduce((n, s) => n + s.shares, 0) !== total ||
    schedule.filter((s) => s.date > asOf).reduce((n, s) => n + s.shares, 0) !==
      unvested
  )
    inconsistent();
}

function readGrant(row: string[]) {
  const result = grantRow.safeParse(row);
  if (!result.success)
    throw new DocumentParseError(
      "unrecognized_layout",
      "Expected accepted, uncanceled RSUs with share withholding",
    );
  return result.data;
}

/** Rows are grouped by award, with future releases sometimes printed
 * before past ones. A partial schedule must never replace a complete one. */
export function parseGrants({
  asOf,
  rows,
}: Extract<DocumentContent, { format: "awards" }>): DocumentRecords {
  const items: Grant[] = [];
  const totals = new Map<string, number>();
  if (rows[0]?.[0] !== "Award Date" || rows[0][8] !== "Award ID") {
    throw new DocumentParseError(
      "unrecognized_layout",
      "Missing Equity Details headings",
    );
  }
  let value: bigint | undefined;
  for (const row of rows.slice(1)) {
    if (row[0] === "Totals") {
      value = money.safeParse(row[5]).data;
      break;
    }
    if (row[0] !== undefined && row[0] !== "") {
      const grant = readGrant(row);
      const [grantDate, symbol] = grant;
      const total = grant[4];
      const valueCents = grant[5];
      const grantId = grant[8];
      const vested = grant[9];
      const unvested = grant[10];
      if (total !== vested + unvested || totals.has(grantId)) inconsistent();
      totals.set(grantId, total);
      items.push({
        asOf,
        grantId,
        grantDate,
        symbol,
        unvested,
        valueCents,
        schedule: [],
      });
    } else {
      appendVest(row, items.at(-1));
    }
  }
  if (
    items.length === 0 ||
    items.reduce((sum, g) => sum + g.valueCents, 0n) !== value
  )
    inconsistent();
  for (const grant of items) validate(grant, totals.get(grant.grantId) ?? 0);
  return { type: "grants", items };
}
