/** The item rows of a Costco warehouse receipt, with savings applied. */

import {
  type Cents,
  parseDollarsToCents,
  sumCents,
} from "@shepherdjerred/finance/engine/money.ts";
import type { ReceiptRecord } from "./records.ts";
import { DocumentParseError } from "./types.ts";

const MONEY = String.raw`([\d,]+\.\d{2})`;
const ITEM_ROW = new RegExp(
  String.raw`^(?:[EF] )?(\d{2,}) (.+) ${MONEY} [NY]$`,
);
/** A long name wraps around its own row, which keeps only number and price. */
const BARE_ITEM_ROW = new RegExp(
  String.raw`^(?:[EF] )?(\d{2,}) ${MONEY} [NY]$`,
);
/** Coupon number, then the item number or part of its name, then the saving. */
const DISCOUNT_ROW = new RegExp(String.raw`^\d+ ?\/ ?(.+) ${MONEY}-$`);
const BARE_DISCOUNT_ROW = new RegExp(String.raw`^\d+ ${MONEY}-$`);
const QUANTITY_ROW = /^\d+ ?@ ?[\d,]+\.\d{2}$/;
const SUBTOTAL_ROW = new RegExp(`^SUBTOTAL ${MONEY}$`);
const TAX_ROW = new RegExp(`^TAX ${MONEY}$`);
const TOTAL_ROW = new RegExp(String.raw`^\*{4} TOTAL ${MONEY}$`);
const PAGE_MARKS = /costco\.com|^\d{4}-\d{2}-\d{2}, /;

type Item = {
  readonly sku: string;
  readonly title: string;
  readonly priceCents: Cents;
  discountCents: Cents;
};

function isWrappedName(line: string): boolean {
  return (
    !/\d\.\d{2}|^\/|^\d{12,}$|^Member/.test(line) &&
    !QUANTITY_ROW.test(line) &&
    /[A-Z]/i.test(line)
  );
}

function readItem(lines: readonly string[], index: number): Item | undefined {
  const line = lines[index] ?? "";
  const [, sku, name, price] = ITEM_ROW.exec(line) ?? [];
  if (sku !== undefined && name !== undefined && price !== undefined) {
    return {
      sku,
      title: name,
      priceCents: parseDollarsToCents(price),
      discountCents: 0n,
    };
  }
  const [, bareSku, barePrice] = BARE_ITEM_ROW.exec(line) ?? [];
  if (bareSku === undefined || barePrice === undefined) return undefined;
  const title = [lines[index - 1] ?? "", lines[index + 1] ?? ""]
    .filter((part) => isWrappedName(part))
    .join(" ");
  return {
    sku: bareSku,
    title: title === "" ? `Item ${bareSku}` : title,
    priceCents: parseDollarsToCents(barePrice),
    discountCents: 0n,
  };
}

function discountedItem(
  items: readonly Item[],
  reference: string,
): Item | undefined {
  const [firstWord = reference] = reference.split(" ");
  return (
    items.findLast((item) => item.sku === reference) ??
    items.findLast((item) => item.title.includes(reference)) ??
    items.findLast((item) => item.title.includes(firstWord))
  );
}

function applyDiscount(items: readonly Item[], line: string): void {
  const [, reference, named] = DISCOUNT_ROW.exec(line) ?? [];
  const amount = named ?? BARE_DISCOUNT_ROW.exec(line)?.[1];
  if (amount === undefined) return;
  const item =
    reference === undefined
      ? items.at(-1)
      : discountedItem(items, reference.trim());
  if (item === undefined) {
    throw new DocumentParseError(
      "inconsistent_figures",
      "A saving on this receipt names no item",
    );
  }
  item.discountCents -= parseDollarsToCents(amount);
}

function amountOn(
  lines: readonly string[],
  pattern: RegExp,
): Cents | undefined {
  for (const line of lines) {
    const amount = pattern.exec(line)?.[1];
    if (amount !== undefined) return parseDollarsToCents(amount);
  }
  return undefined;
}

export function readWarehouseReceipt(
  printed: readonly string[],
): Omit<ReceiptRecord, "orderId" | "date"> {
  const lines = printed.filter((line) => !PAGE_MARKS.test(line));
  const subtotalCents = amountOn(lines, SUBTOTAL_ROW);
  const totalCents = amountOn(lines, TOTAL_ROW);
  if (subtotalCents === undefined || totalCents === undefined) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "No subtotal and total on this receipt",
    );
  }

  const items: Item[] = [];
  const itemRows = lines.slice(
    0,
    lines.findIndex((line) => SUBTOTAL_ROW.test(line)),
  );
  for (const [index, line] of itemRows.entries()) {
    const item = readItem(itemRows, index);
    if (item === undefined) applyDiscount(items, line);
    else items.push(item);
  }

  const priced = items.map(({ title, priceCents, discountCents }) => ({
    title,
    priceCents,
    discountCents,
    netPriceCents: priceCents + discountCents,
  }));
  if (sumCents(priced.map((item) => item.netPriceCents)) !== subtotalCents) {
    throw new DocumentParseError(
      "inconsistent_figures",
      "The items do not add up to the subtotal",
    );
  }
  return {
    source: "warehouse",
    items: priced,
    subtotalCents,
    taxCents: amountOn(lines, TAX_ROW) ?? 0n,
    totalCents,
  };
}
