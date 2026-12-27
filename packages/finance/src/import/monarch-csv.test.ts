import { describe, expect, test } from "vitest";
import {
  buildMonarchImportPlan,
  computeCanonicalDedupHash,
  parseMonarchBalancesCsv,
  parseMonarchTransactionsCsv,
} from "./monarch-csv.ts";

const SAMPLE_TRANSACTIONS_CSV = [
  "Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags,Owner,Reviewed,Reviewed At,Reviewed By,Pending,Id",
  '2026-04-10,Costco,Groceries,Chase Sapphire Reserve,"COSTCO WHSE #0102, WA","🧾 2x paper towels, eggs",-142.50,"household, bulk",Jerred,true,2026-04-11T15:30:00Z,Jerred,false,monarch-tx-1',
  "2026-04-10,Blue Bottle Coffee,Coffee Shops,Chase Sapphire Reserve,BLUE BOTTLE COFFEE,,-5.75,,Jerred,false,,,false,monarch-tx-2",
  "2026-04-10,Blue Bottle Coffee,Coffee Shops,Chase Sapphire Reserve,BLUE BOTTLE COFFEE,,-5.75,,Jerred,false,,,false,monarch-tx-3",
  "2026-04-01,Chase Payment,Credit Card Payment,Chase Checking,CHASE CREDIT CRD AUTOPAY,,-2500.00,,Jerred,true,2026-04-02T10:00:00Z,Jerred,false,monarch-tx-4",
  "2021-06-15,Old Bookstore,Shopping,Closed Wells Fargo Checking,OLD BOOKSTORE,,-24.99,,Jerred,true,2021-06-16T08:00:00Z,Jerred,false,monarch-tx-5",
].join("\n");

const SAMPLE_BALANCES_CSV = [
  "Date,Balance,Account",
  "2026-04-10,-1520.45,Chase Sapphire Reserve",
  "2026-04-10,8450.00,Chase Checking",
  "2021-06-30,0.00,Closed Wells Fargo Checking",
].join("\n");

describe("Monarch CSV importer", () => {
  test("parses transactions preserving 🧾 notes, reviewed metadata, tags, and duplicate same-day disambiguation", () => {
    const result = parseMonarchTransactionsCsv(SAMPLE_TRANSACTIONS_CSV);
    expect(result.errors).toHaveLength(0);
    expect(result.transactions).toHaveLength(5);

    const costco = result.transactions[0];
    expect(costco?.amountCents).toBe(-14_250n);
    expect(costco?.notes).toBe("🧾 2x paper towels, eggs");
    expect(costco?.tags).toEqual(["household", "bulk"]);
    expect(costco?.reviewed).toBe(true);
    expect(costco?.needsReview).toBe(false);
    expect(costco?.reviewedAt?.toISOString()).toBe("2026-04-11T15:30:00.000Z");
    expect(costco?.externalRefs).toEqual({ monarchId: "monarch-tx-1" });

    // Two identical $5.75 coffees on the same day get distinct deterministic dedup hashes
    const coffee1 = result.transactions[1];
    const coffee2 = result.transactions[2];
    expect(coffee1?.dedupHash).not.toBe(coffee2?.dedupHash);

    // Transfer category sets isTransfer = true
    const ccPayment = result.transactions[3];
    expect(ccPayment?.isTransfer).toBe(true);
  });

  test("computes provider-agnostic dedupHash identical across Monarch and SimpleFIN/Teller", () => {
    const fromMonarch = computeCanonicalDedupHash({
      accountName: "Chase Sapphire Reserve",
      date: "2026-04-10",
      amountCents: -14_250n,
      originalStatement: "COSTCO WHSE #0102, WA",
      merchantName: "Costco",
    });
    const fromSimpleFin = computeCanonicalDedupHash({
      accountName: "  chase sapphire reserve ",
      date: "2026-04-10",
      amountCents: -14_250n,
      originalStatement: "costco whse 0102 wa",
      merchantName: "COSTCO WHOLESALE",
    });
    expect(fromMonarch).toBe(fromSimpleFin);
  });

  test("builds idempotent import plan and infers active vs archived accounts", () => {
    const firstPlan = buildMonarchImportPlan({
      transactionsCsv: SAMPLE_TRANSACTIONS_CSV,
      balancesCsv: SAMPLE_BALANCES_CSV,
      asOfDate: "2026-04-15",
    });

    expect(firstPlan.errors).toHaveLength(0);
    expect(firstPlan.newTransactions).toHaveLength(5);
    expect(firstPlan.skippedDuplicateCount).toBe(0);
    expect(firstPlan.balances).toHaveLength(3);

    const accountsByName = new Map(firstPlan.accounts.map((a) => [a.name, a]));
    expect(accountsByName.get("Chase Sapphire Reserve")).toMatchObject({
      type: "credit_card",
      isAsset: false,
      isArchived: false,
      latestBalanceCents: -152_045n,
    });
    expect(accountsByName.get("Chase Checking")).toMatchObject({
      type: "checking",
      isAsset: true,
      isArchived: false,
      latestBalanceCents: 845_000n,
    });
    expect(accountsByName.get("Closed Wells Fargo Checking")).toMatchObject({
      type: "checking",
      isAsset: true,
      isArchived: true,
      latestBalanceCents: 0n,
    });

    // Re-importing the exact same CSV with existing hashes produces 0 new transactions
    const existingHashes = new Set(
      firstPlan.newTransactions.map((tx) => tx.dedupHash),
    );
    const secondPlan = buildMonarchImportPlan({
      transactionsCsv: SAMPLE_TRANSACTIONS_CSV,
      balancesCsv: SAMPLE_BALANCES_CSV,
      asOfDate: "2026-04-15",
      existingDedupHashes: existingHashes,
    });

    expect(secondPlan.newTransactions).toHaveLength(0);
    expect(secondPlan.skippedDuplicateCount).toBe(5);
  });

  test("rejects invalid headers and reports malformed rows", () => {
    expect(() =>
      parseMonarchTransactionsCsv("Date,Amount\n2026-01-01,10"),
    ).toThrow(/missing columns/);
    const badBalance = parseMonarchBalancesCsv(
      "Date,Balance,Account\nnot-a-date,100.00,Checking\n2026-04-10,bad,Checking",
    );
    expect(badBalance.balances).toHaveLength(0);
    expect(badBalance.errors).toHaveLength(2);
  });
});
