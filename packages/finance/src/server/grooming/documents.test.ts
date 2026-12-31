import { runEnrichmentPipeline } from "@shepherdjerred/finance/enrichment/pipeline.ts";
import { expect, it } from "vitest";

it("prefers a document over an email about the same purchase", async () => {
  const { proposals } = await runEnrichmentPipeline({
    transactions: [
      {
        id: "t1",
        date: "2030-04-10",
        amountCents: -1000n,
        merchant: "Venmo",
        accountName: "Checking",
        category: "Shopping",
        status: "review",
      },
    ],
    emails: [
      {
        id: "e1",
        subject: "You paid Example Person $10.00",
        fromAddress: "venmo@venmo.com",
        receivedAt: "2030-04-10T10:00:00Z",
        excerptText: "You paid Example Person $10.00",
      },
    ],
    documentEvidence: [
      {
        transactionId: "t1",
        vendor: "venmo",
        sourceTruth: true,
        confidence: 0.95,
        note: "From the statement",
        emailRefIds: [],
      },
    ],
  });
  expect(proposals[0]?.note).toBe("From the statement");
});
