import { describe, expect, test } from "vitest";
import { buildEnrichmentNote, planEnrichmentNotes } from "./notes.ts";
import { NOTE_PREFIX } from "./types.ts";
import type { EnrichedTransaction } from "./types.ts";

describe("buildEnrichmentNote", () => {
  test("summarises an RSU vest, thousands separated", () => {
    const note = buildEnrichmentNote({
      vest: {
        vestDate: "2026-06-20",
        symbol: "ACME",
        awardCount: 3,
        shares: 2400,
        fairMarketValue: 25.5,
        grossValue: 61_200,
        sharesWithheld: 1100,
        netShares: 1300,
        taxes: 28_050,
      },
      enrichmentSource: "equity",
    });
    expect(note).toBe(
      `${NOTE_PREFIX}RSU vest 2026-06-20: 3 awards, 2,400 sh @ $25.50 = ` +
        `$61,200.00 gross; 1,100 sh withheld for taxes ($28,050.00); ` +
        `1,300 net shares`,
    );
  });

  test("says award, not awards, for a single grant", () => {
    const note = buildEnrichmentNote({
      vest: {
        vestDate: "2025-03-20",
        symbol: "ACME",
        awardCount: 1,
        shares: 1000,
        fairMarketValue: 30,
        grossValue: 30_000,
        sharesWithheld: 300,
        netShares: 700,
        taxes: 9000,
      },
      enrichmentSource: "equity",
    });
    expect(note).toContain("1 award, 1,000 sh");
  });

  test("a paystub note names the unusual earnings and skips routine salary", () => {
    const note = buildEnrichmentNote({
      payslip: {
        periodStart: "2026-09-01",
        periodEnd: "2026-09-15",
        grossPay: 9500.5,
        netPay: 5200.25,
        employeeTaxes: 2500.25,
        preTaxDeductions: 1000,
        earnings: [
          { label: "Regular Salary Pay", amount: 6000 },
          { label: "Sign on Bonus", amount: 3500.5 },
        ],
        taxes: [],
        deductions: [],
        grossChangePercent: 5.5,
      },
      enrichmentSource: "paystub",
    });
    expect(note).toContain("gross $9,500.50 -> net $5,200.25");
    expect(note).toContain("incl. Sign on Bonus $3,500.50");
    expect(note).not.toContain("Regular Salary");
    expect(note).toContain("gross +5.5% vs prior");
  });

  test("formats Amazon items", () => {
    const note = buildEnrichmentNote({
      items: [
        { title: "USB-C Charger", price: 25.5 },
        { title: "Desk Lamp", price: 45 },
      ],
      enrichmentSource: "amazon",
    });
    expect(note).toBe(
      `${NOTE_PREFIX}Amazon: USB-C Charger ($25.50), Desk Lamp ($45.00)`,
    );
  });

  test("labels Costco items as Costco", () => {
    const note = buildEnrichmentNote({
      items: [{ title: "GIFT CARD PACK", price: 79.99 }],
      enrichmentSource: "costco",
    });
    expect(note).toContain("Costco: GIFT CARD PACK");
  });

  test("formats Bilt bill breakdown", () => {
    const note = buildEnrichmentNote({
      billBreakdown: [
        { serviceType: "Rent", amount: -2500 },
        { serviceType: "Water", amount: -50 },
      ],
      enrichmentSource: "bilt",
    });
    expect(note).toBe(`${NOTE_PREFIX}Bilt bill: Rent $2,500.00; Water $50.00`);
  });

  test("formats USAA insurance lines", () => {
    const note = buildEnrichmentNote({
      insuranceLines: [
        { policyType: "Auto Insurance", amount: 150 },
        { policyType: "Renters Insurance", amount: 50 },
      ],
      enrichmentSource: "usaa",
    });
    expect(note).toBe(
      `${NOTE_PREFIX}USAA: Auto Insurance $150.00; Renters Insurance $50.00`,
    );
  });

  test("formats Venmo payment context", () => {
    const note = buildEnrichmentNote({
      paymentNote: "dinner",
      paymentDirection: "sent",
      paymentCounterparty: "Alice",
      enrichmentSource: "venmo",
    });
    expect(note).toBe(`${NOTE_PREFIX}Venmo to Alice: "dinner"`);
  });

  test("returns undefined when there is nothing to say", () => {
    expect(buildEnrichmentNote({ enrichmentSource: "amazon" })).toBeUndefined();
    expect(
      buildEnrichmentNote({ items: [], enrichmentSource: "amazon" }),
    ).toBeUndefined();
  });
});

function enriched(
  notes: string,
  items = [{ title: "Widget", price: 9.99 }],
): EnrichedTransaction {
  return {
    transaction: {
      id: "t1",
      amount: -9.99,
      pending: false,
      date: "2026-01-01",
      hideFromReports: false,
      plaidName: "AMZN",
      notes,
      isRecurring: false,
      reviewStatus: "none",
      needsReview: false,
      isSplitTransaction: false,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
      category: { id: "c", name: "Shopping" },
      merchant: { id: "m", name: "Amazon", transactionsCount: 1 },
      account: { id: "a", displayName: "Card" },
      tags: [],
    },
    enrichment: { items, enrichmentSource: "amazon" },
    tier: 2,
    deepPath: "amazon",
  };
}

describe("planEnrichmentNotes and Monarch's NFKC normalization", () => {
  test("does not rewrite a note the server stored in a normalized form", () => {
    // Monarch returns "Ryzen\u{2122}" as "RyzenTM" and a non-breaking hyphen
    // as a plain one. Comparing raw text finds a difference every run and
    // rewrites the same notes forever.
    const items = [
      { title: "AMD Ryzen\u{2122} 9 Multi\u{2011}Gig", price: 511.01 },
    ];
    const sent = buildEnrichmentNote({ items, enrichmentSource: "amazon" });
    expect(sent).toContain("\u{2122}");

    const asStored = (sent ?? "").normalize("NFKC");
    expect(asStored).not.toBe(sent);
    expect(planEnrichmentNotes([enriched(asStored, items)])).toHaveLength(0);
  });
});

describe("planEnrichmentNotes", () => {
  test("plans a note for an unnoted transaction", () => {
    const planned = planEnrichmentNotes([enriched("")]);
    expect(planned).toHaveLength(1);
    expect(planned[0]?.replacing).toBe("none");
  });

  test("never touches a hand-written note", () => {
    expect(planEnrichmentNotes([enriched("my own note")])).toHaveLength(0);
  });

  test("is idempotent when the note already matches", () => {
    const note = "🧾 Amazon: Widget ($9.99)";
    expect(planEnrichmentNotes([enriched(note)])).toHaveLength(0);
  });

  test("flags replacement of an email-derived note", () => {
    const planned = planEnrichmentNotes([enriched("🧾 Email: something")]);
    expect(planned[0]?.replacing).toBe("email");
  });

  test("flags replacement of a stale vendor note", () => {
    const planned = planEnrichmentNotes([
      enriched("🧾 Amazon: Old item ($1.00)"),
    ]);
    expect(planned[0]?.replacing).toBe("pipeline");
  });
});
