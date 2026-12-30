import { describe, expect, test, beforeEach, afterEach } from "vitest";
import { parseVenmoCSV } from "./parser.ts";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

let tempDir = "";

async function writeTempCSV(name: string, content: string): Promise<string> {
  const filePath = path.join(tempDir, name);
  await Bun.write(filePath, content);
  return filePath;
}

const SAMPLE_CSV = `Username,alex-rivera
Phones,2065550100
,ID,Datetime,Type,Status,Note,From,To,Amount (total),Amount (tip),Amount (tax),Amount (fee),Tax Rate,Tax Exempt,Funding Source,Destination,Beginning Balance,Ending Balance,Statement Period Venmo Fees,Terminal Location,Year to Date Venmo Fees,Disclaimer
,,,,,,,,,,,,,,,,,$1234.56,$1234.56,$0.00,,$0.00,
,1000000000000000001,2025-02-26T17:53:50,Payment,Complete,Alex's lunch split! ;),Sam Patel,Alex Rivera,+ $100.00,,0,,0,,,Venmo balance,,,,Venmo,,
,1000000000000000002,2025-03-03T02:39:32,Payment,Complete,Coffee shop,Alex Rivera,Jordan Lee,- $25.75,,0,$0.75,0,,Visa *0000,,,,,Venmo,,
,9999999999999999999,2025-03-05T10:00:00,Standard Transfer,Complete,,,Alex Rivera,- $500.00,,0,,0,,,,,,,,
,8888888888888888888,2025-03-06T12:00:00,Credit Card Reward,Complete,,,Alex Rivera,+ $5.00,,0,,0,,,,,,,,
`;

describe("parseVenmoCSV", () => {
  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "monarch-venmo-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("parses payment transactions from CSV", async () => {
    const tmpPath = await writeTempCSV("test-venmo.csv", SAMPLE_CSV);
    const transactions = await parseVenmoCSV(tmpPath);

    expect(transactions).toHaveLength(2);
    expect(transactions[0]?.id).toBe("1000000000000000001");
    expect(transactions[0]?.type).toBe("Payment");
    expect(transactions[1]?.id).toBe("1000000000000000002");
    expect(transactions[1]?.type).toBe("Payment");
  });

  test("parses positive amount correctly", async () => {
    const tmpPath = await writeTempCSV("test-venmo2.csv", SAMPLE_CSV);
    const transactions = await parseVenmoCSV(tmpPath);

    expect(transactions[0]?.amount).toBe(100);
  });

  test("parses negative amount correctly", async () => {
    const tmpPath = await writeTempCSV("test-venmo3.csv", SAMPLE_CSV);
    const transactions = await parseVenmoCSV(tmpPath);

    expect(transactions[1]?.amount).toBe(-25.75);
  });

  test("parses fee amount correctly", async () => {
    const tmpPath = await writeTempCSV("test-venmo4.csv", SAMPLE_CSV);
    const transactions = await parseVenmoCSV(tmpPath);

    expect(transactions[1]?.fee).toBe(0.75);
  });

  test("filters out non-Payment types", async () => {
    const tmpPath = await writeTempCSV("test-venmo5.csv", SAMPLE_CSV);
    const transactions = await parseVenmoCSV(tmpPath);

    for (const txn of transactions) {
      expect(txn.type).toBe("Payment");
    }

    expect(transactions).toHaveLength(2);
  });

  test("preserves note with special characters", async () => {
    const tmpPath = await writeTempCSV("test-venmo6.csv", SAMPLE_CSV);
    const transactions = await parseVenmoCSV(tmpPath);

    expect(transactions[0]?.note).toBe("Alex's lunch split! ;)");
    expect(transactions[1]?.note).toBe("Coffee shop");
  });

  test("handles note with commas in quoted fields", async () => {
    const csvWithQuotes = `Username,alex-rivera
Phones,2065550100
,ID,Datetime,Type,Status,Note,From,To,Amount (total),Amount (tip),Amount (tax),Amount (fee),Tax Rate,Tax Exempt,Funding Source,Destination,Beginning Balance,Ending Balance,Statement Period Venmo Fees,Terminal Location,Year to Date Venmo Fees,Disclaimer
,,,,,,,,,,,,,,,,,$0.00,$0.00,$0.00,,$0.00,
,1111111111111111111,2025-04-01T12:00:00,Payment,Complete,"Dinner, drinks, and tip",Alice Bob,Carol Dave,- $50.00,,0,,0,,,,,,,,
`;
    const tmpPath = await writeTempCSV("test-venmo7.csv", csvWithQuotes);
    const transactions = await parseVenmoCSV(tmpPath);

    expect(transactions).toHaveLength(1);
    expect(transactions[0]?.note).toBe("Dinner, drinks, and tip");
  });
});
