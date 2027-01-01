/**
 * Costco receipts printed from costco.com (warehouse, fuel and online), and
 * the order file an older importer kept of the same receipts.
 */

import { z } from "zod";
import {
  type Cents,
  parseDollarsToCents,
  sumCents,
} from "@shepherdjerred/finance/engine/money.ts";
import { readWarehouseReceipt } from "./costco-warehouse.ts";
import type { DocumentRecords, ReceiptRecord } from "./records.ts";
import { moneyOnLine, pdfLines, statementDate, textContent } from "./text.ts";
import { type DocumentContent, DocumentParseError } from "./types.ts";

type ReceiptBody = Omit<ReceiptRecord, "orderId" | "date">;

/** "<title> <quantity> <status> $<price>"; the title continues below. */
const ONLINE_ITEM_ROW = /^(.+) \d+ [a-z]+ \$[\d,]+\.\d{2}$/i;

function item(title: string, priceCents: Cents): ReceiptRecord["items"][0] {
  return { title, priceCents, discountCents: 0n, netPriceCents: priceCents };
}

function amountAfter(
  lines: readonly string[],
  label: string,
): Cents | undefined {
  const line = lines.find((text) => text.startsWith(label));
  return line === undefined ? undefined : moneyOnLine(line).at(-1);
}

function readFuelReceipt(lines: readonly string[]): ReceiptBody {
  const totalCents = amountAfter(lines, "Total Sale");
  if (totalCents === undefined) {
    throw new DocumentParseError("unrecognized_layout", "No fuel total");
  }
  return {
    source: "warehouse",
    items: [item("Kirkland Signature Fuel", totalCents)],
    subtotalCents: totalCents,
    taxCents: 0n,
    totalCents,
  };
}

function readOnlineItems(lines: readonly string[]): ReceiptRecord["items"] {
  const items: ReceiptRecord["items"] = [];
  for (const [index, line] of lines.entries()) {
    const start = ONLINE_ITEM_ROW.exec(line)?.[1];
    const priceCents = moneyOnLine(line).at(-1);
    if (start === undefined || priceCents === undefined) continue;
    const below = lines.slice(index + 1);
    const end = below.findIndex((text) => /^(?:Item #|\$)/.test(text));
    const title = [start, ...below.slice(0, Math.max(end, 0))].join(" ");
    items.push(item(title, priceCents));
  }
  return items;
}

function readOnlineOrder(lines: readonly string[]): ReceiptBody {
  const totalCents = amountAfter(lines, "Order Total");
  const items = readOnlineItems(lines);
  if (totalCents === undefined || items.length === 0) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "No items or total on this online order",
    );
  }
  return {
    source: "online",
    items,
    subtotalCents:
      amountAfter(lines, "Subtotal") ??
      sumCents(items.map((entry) => entry.netPriceCents)),
    taxCents: amountAfter(lines, "Tax") ?? 0n,
    totalCents,
  };
}

function readReceipt(lines: readonly string[]): ReceiptBody {
  if (lines.some((line) => line.startsWith("Order Number"))) {
    return readOnlineOrder(lines);
  }
  return lines.some((line) => line.startsWith("Pump"))
    ? readFuelReceipt(lines)
    : readWarehouseReceipt(lines);
}

function firstCapture(
  lines: readonly string[],
  pattern: RegExp,
): string | undefined {
  return lines
    .map((line) => pattern.exec(line)?.[1])
    .find((value) => value !== undefined);
}

function parseReceiptPdf(content: DocumentContent): ReceiptRecord {
  const lines = pdfLines(content);
  const date = statementDate(
    firstCapture(lines, /^(?:Date: )?(\d{2}\/\d{2}\/(?:\d{4}|\d{2}))\b/) ?? "",
  );
  // The barcode, the online order number, or a fuel receipt's transaction.
  const orderId = firstCapture(lines, /^(?:TranID# ?)?(\d{9,})(?: [a-z].*)?$/i);
  if (date === undefined || orderId === undefined) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "No date and receipt number",
    );
  }
  return { orderId, date, ...readReceipt(lines) };
}

const OrderFileSchema = z.object({
  orders: z.array(
    z.object({
      orderId: z.string(),
      date: z.iso.date(),
      total: z.number(),
      items: z.array(z.object({ title: z.string(), price: z.number() })),
      source: z.enum(["online", "warehouse"]),
    }),
  ),
});

function parseOrderFile(text: string): ReceiptRecord[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new DocumentParseError("wrong_format", "Expected a PDF or JSON file");
  }
  const parsed = OrderFileSchema.safeParse(json);
  if (!parsed.success) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "Not a Costco order file",
    );
  }
  return parsed.data.orders.map((order) => {
    const items = order.items.map(({ title, price }) =>
      item(title, parseDollarsToCents(price.toFixed(2))),
    );
    const totalCents = parseDollarsToCents(order.total.toFixed(2));
    const subtotalCents = sumCents(items.map((entry) => entry.netPriceCents));
    // The file keeps no tax, only prices and what was charged.
    return {
      orderId: order.orderId,
      source: order.source,
      date: order.date,
      items,
      subtotalCents,
      taxCents: 0n,
      totalCents,
    };
  });
}

export function parseCostcoDocument(content: DocumentContent): DocumentRecords {
  return {
    type: "receipts",
    items:
      content.format === "pdf"
        ? [parseReceiptPdf(content)]
        : parseOrderFile(textContent(content, "JSON")),
  };
}
