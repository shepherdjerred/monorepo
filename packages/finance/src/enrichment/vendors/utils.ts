/**
 * Shared pure parsing, date-window, CSV, and exact split-allocation utilities
 * for vendor extractors.
 */

import {
  type Cents,
  absCents,
  allocateSplitCents,
  parseDollarsToCents,
  sumCents,
} from "@shepherdjerred/finance/engine/money.ts";
import type {
  EnrichmentEmailInput,
  EnrichmentSplitProposal,
} from "@shepherdjerred/finance/enrichment/types.ts";

const DAY_MS = 86_400_000;

const MONTH_MAP: Readonly<Record<string, string>> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const US_DATE_PATTERN = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const MONTH_NAME_DATE_PATTERN =
  /([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i;

export function extractEmailBody(email: EnrichmentEmailInput): string {
  return email.rawBody ?? email.excerptText;
}

export function emailDateIso(email: EnrichmentEmailInput): string {
  if (email.receivedAt instanceof Date) {
    return Number.isNaN(email.receivedAt.getTime())
      ? ""
      : email.receivedAt.toISOString().slice(0, 10);
  }
  const isoPrefix = /^(\d{4}-\d{2}-\d{2})/.exec(email.receivedAt.trim());
  if (isoPrefix?.[1] !== undefined) {
    return isoPrefix[1];
  }
  const parsed = new Date(email.receivedAt);
  return Number.isNaN(parsed.getTime())
    ? ""
    : parsed.toISOString().slice(0, 10);
}

export function parseUsDate(raw: string): string | undefined {
  const match = US_DATE_PATTERN.exec(raw.trim());
  if (match === null) {
    return undefined;
  }
  const month = (match[1] ?? "").padStart(2, "0");
  const day = (match[2] ?? "").padStart(2, "0");
  const year = match[3] ?? "";
  return `${year}-${month}-${day}`;
}

export function parseMonthNameDate(text: string): string | undefined {
  const match = MONTH_NAME_DATE_PATTERN.exec(text);
  if (match === null) {
    return undefined;
  }
  const month = MONTH_MAP[(match[1] ?? "").slice(0, 3).toLowerCase()];
  if (month === undefined) {
    return undefined;
  }
  const day = (match[2] ?? "").padStart(2, "0");
  const year = match[3] ?? "";
  return `${year}-${month}-${day}`;
}

export function monthAbbrevToNumber(abbrev: string): string | undefined {
  return MONTH_MAP[abbrev.slice(0, 3).toLowerCase()];
}

function parseUtcMidnightMs(isoDate: string): number | undefined {
  const match = ISO_DATE_PATTERN.exec(isoDate.trim());
  if (match === null) {
    return undefined;
  }
  const year = Number.parseInt(match[1] ?? "", 10);
  const month = Number.parseInt(match[2] ?? "", 10);
  const day = Number.parseInt(match[3] ?? "", 10);
  const ms = Date.UTC(year, month - 1, day);
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * Signed day difference `(toDate - fromDate)` in whole days.
 * Returns `undefined` when either date is unparseable so matchers fail closed.
 */
export function signedDaysBetween(
  fromIso: string,
  toIso: string,
): number | undefined {
  const fromMs = parseUtcMidnightMs(fromIso);
  const toMs = parseUtcMidnightMs(toIso);
  if (fromMs === undefined || toMs === undefined) {
    return undefined;
  }
  return (toMs - fromMs) / DAY_MS;
}

/**
 * Unsigned day distance between two ISO dates (`YYYY-MM-DD`).
 * Returns `undefined` when either date is unparseable.
 */
export function daysBetween(aIso: string, bIso: string): number | undefined {
  const diff = signedDaysBetween(aIso, bIso);
  return diff === undefined ? undefined : Math.abs(diff);
}

/**
 * Safe wrapper around `parseDollarsToCents` that returns `undefined` on invalid input.
 */
export function tryParseDollarsToCents(raw: string): Cents | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  try {
    return parseDollarsToCents(trimmed);
  } catch {
    return undefined;
  }
}

export type SplitAllocationItem = {
  readonly label: string;
  readonly weightCents: Cents;
  readonly category?: string;
  readonly note?: string;
};

/**
 * Allocates `targetAmountCents` across items proportionally by `abs(weightCents)`
 * using Hamilton's largest-remainder method so that:
 *   `sumCents(splits.map(s => s.amountCents)) === targetAmountCents`
 * is ALWAYS guaranteed, reconciling tax, shipping, and discounts cleanly.
 */
export function allocateSignedSplits(
  targetAmountCents: Cents,
  items: readonly SplitAllocationItem[],
): EnrichmentSplitProposal[] {
  if (items.length === 0) {
    return [];
  }

  const positiveWeights = items.map((item) => {
    const abs = absCents(item.weightCents);
    return abs > 0n ? abs : 1n;
  });

  const allocated = allocateSplitCents(targetAmountCents, positiveWeights);

  const proposals: EnrichmentSplitProposal[] = items.map((item, idx) => ({
    label: item.label,
    amountCents: allocated[idx] ?? 0n,
    ...(item.category === undefined ? {} : { category: item.category }),
    ...(item.note === undefined ? {} : { note: item.note }),
  }));

  // Defensive invariant check: split conservation must always hold.
  if (sumCents(proposals.map((p) => p.amountCents)) !== targetAmountCents) {
    throw new Error("Internal error: split allocation failed sum conservation");
  }

  return proposals;
}

/**
 * Minimal RFC 4180 CSV parser handling quoted fields and escaped quotes (`""`).
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === undefined) {
      continue;
    }
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }

  fields.push(current);
  return fields;
}

export function parseCsvRows(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => parseCsvLine(line));
}

/** The host of a From header that holds exactly one plain address. */
function senderHost(fromAddress: string): string | undefined {
  const unquoted = fromAddress
    .replaceAll(/"(?:[^"\\]|\\.)*"/gu, "")
    .replaceAll(/\([^()]*\)/gu, "")
    .trim();
  const address = /^[^<>@,;]*<([^<>]*)>$/u.exec(unquoted)?.[1] ?? unquoted;
  return /^[^\s<>@,;:]+@([a-z\d-]+(?:\.[a-z\d-]+)+)$/iu
    .exec(address.trim())?.[1]
    ?.toLowerCase();
}

/**
 * Whether an email was sent from one of these domains or below it. Anybody can
 * write a subject, a display name or a (comment), so those never count.
 */
export function isFromDomain(
  fromAddress: string,
  ...domains: readonly string[]
): boolean {
  const host = senderHost(fromAddress);
  return (
    host !== undefined &&
    domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
  );
}
