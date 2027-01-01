import { expect, test } from "vitest";
import { parseDocument } from "@shepherdjerred/finance/documents/parse.ts";
import {
  DocumentRecordsSchema,
  recordsToJson,
  type DocumentRecords,
} from "@shepherdjerred/finance/documents/records.ts";
import { DocumentContentSchema } from "@shepherdjerred/finance/documents/types.ts";
import { schedule } from "./schedule.ts";
import { forecast } from "./forecast.ts";

const asOf = "2030-01-01";
function awards(quantity = "10") {
  const rows = [
    [
      "Award Date",
      "Symbol",
      "Award Type",
      "Award Price",
      "Granted",
      "Unvested Market Value",
      "Tax Election",
      "Grant Agreement Status",
      "Award ID",
      "Vested",
      "Unvested",
      "Canceled",
    ],
    [
      "01-01-2029",
      "PINS",
      "RSU",
      "0",
      "30",
      "200",
      "Withhold Shares",
      "Accepted",
      "sample",
      "10",
      "20",
      "0",
    ],
    ["", "Vesting Schedule"],
    ["", "Vest Date", "# of Shares"],
    ["", "09-15-2030", "10"],
    ["", "03-15-2030", quantity],
    ["", "03-15-2029", "10"],
    ["Totals", "", "", "", "", "200"],
  ].map((row) => Array.from({ length: 12 }, (_, i) => row[i] ?? ""));
  return parseDocument(
    "schwab-equity",
    DocumentContentSchema.parse({ format: "awards", rows, asOf }),
  );
}

function records() {
  const workbook = awards();
  if (!workbook.ok) throw new Error(workbook.error.message);
  return DocumentRecordsSchema.parse(recordsToJson(workbook.records));
}
const releases: DocumentRecords = {
  type: "vests",
  items: ["2029-03-15", "2029-12-15"].map((vestDate, i) => ({
    vestDate,
    symbol: "PINS",
    grantId: i === 0 ? "sample" : "other",
    sharesVested: 10,
    grossValueCents: 10_000n,
    fmvCents: 1000n,
    sharesWithheld: 4 - i,
    netShares: 6 + i,
    taxesWithheldCents: BigInt(4 - i) * 1000n,
  })),
};

test("sorts a full snapshot, rejecting partial grants", () => {
  expect(awards("8")).toMatchObject({
    ok: false,
    error: { code: "inconsistent_figures" },
  });
  const report = schedule([records(), records()], [], asOf);
  expect(report.reportedValue).toBe(200);
  expect(report.upcoming.map((r) => r.date)).toEqual([
    "2030-03-15",
    "2030-09-15",
  ]);
  expect(forecast(report.upcoming, 10, null, 0).net).toBeNull();
});

test("projects from the same quarter or most recent actual and applies fees once per date", () => {
  const report = schedule([records(), releases, releases], [], asOf);
  expect(report.history).toHaveLength(2);
  expect(report.upcoming.map((r) => r.rate)).toEqual([0.4, 0.3]);
  const result = forecast(report.upcoming, 10, null, 1);
  expect(result).toMatchObject({
    shares: 20,
    gross: 200,
    net: 128,
    comparison: 124,
  });
  expect(forecast(report.upcoming, 20, 0.25, 0).net).toBe(300);
});

test("shows a matched sale once, leaving ambiguous ledger entries unconfirmed", () => {
  const trades: DocumentRecords = {
    type: "share-sales",
    items: [
      {
        symbol: "PINS",
        soldDate: "2029-04-11",
        quantity: 6,
        proceedsCents: 6200n,
        costBasisCents: 6000n,
        gainLossCents: 200n,
      },
    ],
  };
  const nearby = { date: "2029-12-16", amount: 100 };
  const report = schedule(
    [records(), releases, trades, trades],
    [nearby, nearby],
    asOf,
  );
  expect(report.history[0]?.settlement).toBeNull();
  expect(report.history[1]).toMatchObject({
    matchedShares: true,
    settlement: { amount: 62 },
  });
});
