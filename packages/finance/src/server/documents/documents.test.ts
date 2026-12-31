import { expect, test } from "vitest";
import { z } from "zod";
import {
  payslipPage,
  pdf,
} from "@shepherdjerred/finance/documents/testing/pages.ts";
import type { DocumentContent } from "@shepherdjerred/finance/documents/types.ts";
import { createHandler } from "@shepherdjerred/finance/server.ts";
import { PrismaFinanceStore } from "@shepherdjerred/finance/server/prisma-store.ts";
import { createFakeFinancePrisma } from "@shepherdjerred/finance/server/testing/fake-prisma.ts";

const ReplySchema = z.object({ result: z.object({ data: z.unknown() }) });

function harness() {
  const { prisma, state } = createFakeFinancePrisma();
  const store = new PrismaFinanceStore(prisma);
  const { handle } = createHandler({ store });
  const send = async (content: DocumentContent, dryRun = false) => {
    const response = await handle(
      new Request("http://localhost/trpc/documents.import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "payslip",
          title: "payslip.pdf",
          sha256: "a".repeat(64),
          mimeType: "application/pdf",
          sizeBytes: 100,
          content,
          dryRun,
        }),
      }),
    );
    expect(response.status).toBe(200);
    const reply: unknown = await response.json();
    return ReplySchema.parse(reply).result.data;
  };
  return { send, state, store };
}

test("the same file is stored once, and its payslip fills the table", async () => {
  const { send, state, store } = harness();
  expect(await send(pdf(payslipPage()))).toEqual({
    status: "imported",
    recordCount: 1,
  });
  expect(await send(pdf(payslipPage()))).toEqual({
    status: "refreshed",
    recordCount: 1,
  });

  const documents = await store.documents.list();
  expect(documents).toMatchObject([
    { kind: "payslip", documentDate: "2030-01-18", recordCount: 1 },
  ]);
  const [loaded] = await store.documents.load();
  expect(loaded?.records.items).toMatchObject([{ netPayCents: 290_000n }]);
  expect([...state.payslips.values()]).toMatchObject([
    {
      employer: "Example Works, Inc.",
      documentId: documents[0]?.id,
      stateTaxCents: 6000n,
      ficaTaxCents: 24_000n,
      retirement401kCents: 20_000n,
      healthInsuranceCents: 1000n,
      employerMatchCents: 10_000n,
      // The share purchase plan has no column of its own.
      otherDeductionsCents: 9000n,
    },
  ]);
  const saved = JSON.stringify(
    [...state.documents.values()],
    (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
  );
  expect(saved).not.toContain("Alex Example");
});

test("a dry run and an unreadable file store nothing", async () => {
  const { send, state } = harness();
  expect(await send(pdf(payslipPage()), true)).toEqual({
    status: "parsed",
    recordCount: 1,
  });
  expect(await send(pdf(["Not a payslip"]))).toMatchObject({
    status: "failed",
    error: { code: "unrecognized_layout" },
  });
  expect(state.documents.size).toBe(0);
});

test("years of payslips fit in one request", async () => {
  const { send } = harness();
  const pages = Array.from({ length: 200 }, () => payslipPage());
  expect(JSON.stringify(pdf(...pages)).length).toBeGreaterThan(256 * 1024);
  expect(await send(pdf(...pages), true)).toMatchObject({ recordCount: 200 });
});
