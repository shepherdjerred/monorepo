/**
 * Signed bigint cent arithmetic, exact split proration, and currency formatting.
 * Pure TypeScript — zero DB, DOM, or React dependencies.
 */

export type Cents = bigint;

const NUMERIC_DOLLAR_PATTERN = /^(?<dollars>[\d,]+)?(?:\.(?<fraction>\d*))?$/;

export function absCents(cents: Cents): Cents {
  return cents < 0n ? -cents : cents;
}

export function signCents(cents: Cents): -1 | 0 | 1 {
  if (cents < 0n) {
    return -1;
  }
  if (cents > 0n) {
    return 1;
  }
  return 0;
}

export function sumCents(values: readonly Cents[]): Cents {
  let total = 0n;
  for (const value of values) {
    total += value;
  }
  return total;
}

/** The middle value, or the higher of the two in the middle. */
export function medianCents(values: readonly Cents[]): Cents {
  const sorted = values.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sorted[Math.floor(sorted.length / 2)] ?? 0n;
}

export function minCents(a: Cents, b: Cents): Cents {
  return a < b ? a : b;
}

export function maxCents(a: Cents, b: Cents): Cents {
  return a > b ? a : b;
}

/**
 * Exact half-up division for non-negative bigints.
 * For signed numerators, rounds half away from zero.
 */
export function divideRoundHalfUp(
  numerator: bigint,
  denominator: bigint,
): bigint {
  if (denominator <= 0n) {
    throw new RangeError("Denominator must be positive");
  }
  const negative = numerator < 0n;
  const absNum = negative ? -numerator : numerator;
  const quotient = (absNum + denominator / 2n) / denominator;
  return negative ? -quotient : quotient;
}

function stripDollarDecorators(input: string): {
  readonly isNegative: boolean;
  readonly body: string;
} {
  let text = input.trim();
  let isNegative = false;

  const startsParen = text.startsWith("(");
  const endsParen = text.endsWith(")");
  if (startsParen !== endsParen) {
    throw new RangeError(`Mismatched parentheses in dollar amount: "${input}"`);
  }
  if (startsParen && endsParen) {
    isNegative = true;
    text = text.slice(1, -1).trim();
  }

  if (text.startsWith("-")) {
    isNegative = true;
    text = text.slice(1).trim();
  } else if (text.startsWith("+")) {
    text = text.slice(1).trim();
  }

  if (text.startsWith("$")) {
    text = text.slice(1).trim();
  }

  return { isNegative, body: text };
}

/**
 * Parses a decimal dollar string (e.g. "-1,234.56", "$42.5", "($12.34)") into
 * signed integer cents without floating-point arithmetic.
 */
export function parseDollarsToCents(input: string): Cents {
  const { isNegative, body } = stripDollarDecorators(input);
  const match = NUMERIC_DOLLAR_PATTERN.exec(body);
  if (match?.groups === undefined) {
    throw new RangeError(`Invalid dollar amount: "${input}"`);
  }

  const rawDollars = match.groups["dollars"] ?? "";
  const rawFraction = match.groups["fraction"] ?? "";
  const cleanDollars = rawDollars.replaceAll(",", "");

  if (cleanDollars.length === 0 && rawFraction.length === 0) {
    throw new RangeError(`Empty numeric dollar amount: "${input}"`);
  }

  const dollarsBigInt = cleanDollars.length > 0 ? BigInt(cleanDollars) : 0n;
  let centsBigInt: bigint;

  switch (rawFraction.length) {
    case 0:
      centsBigInt = dollarsBigInt * 100n;
      break;
    case 1:
      centsBigInt = dollarsBigInt * 100n + BigInt(rawFraction) * 10n;
      break;
    case 2:
      centsBigInt = dollarsBigInt * 100n + BigInt(rawFraction);
      break;
    default: {
      const scale = 10n ** BigInt(rawFraction.length - 2);
      const roundedFrac = divideRoundHalfUp(BigInt(rawFraction), scale);
      centsBigInt = dollarsBigInt * 100n + roundedFrac;
      break;
    }
  }

  if (centsBigInt === 0n) {
    return 0n;
  }
  return isNegative ? -centsBigInt : centsBigInt;
}

export type FormatCentsOptions = {
  readonly currencySymbol?: string;
  readonly showPlus?: boolean;
  readonly accountingParens?: boolean;
};

/** Formats signed integer cents as a currency string without floating-point math. */
export function formatCents(
  cents: Cents,
  options: FormatCentsOptions = {},
): string {
  const symbol = options.currencySymbol ?? "$";
  const showPlus = options.showPlus ?? false;
  const accountingParens = options.accountingParens ?? false;

  const isNegative = cents < 0n;
  const abs = isNegative ? -cents : cents;
  const whole = abs / 100n;
  const frac = abs % 100n;

  const wholeDigits = whole.toString();
  const grouped = wholeDigits.replaceAll(/\B(?=(?:\d{3})+(?!\d))/g, ",");
  const formatted = `${symbol}${grouped}.${frac.toString().padStart(2, "0")}`;

  if (isNegative) {
    return accountingParens ? `(${formatted})` : `-${formatted}`;
  }
  if (showPlus && cents > 0n) {
    return `+${formatted}`;
  }
  return formatted;
}

/**
 * Prorates `totalCents` across positive `weights` using the largest-remainder
 * (Hamilton) method in pure bigint arithmetic.
 *
 * Guarantees:
 * - `result.length === weights.length`
 * - `sumCents(result) === totalCents`
 * - Each share has the same sign as `totalCents` (or 0n).
 */
export function allocateSplitCents(
  totalCents: Cents,
  weights: readonly bigint[],
): Cents[] {
  if (weights.length === 0) {
    if (totalCents === 0n) {
      return [];
    }
    throw new RangeError("Cannot allocate non-zero cents across empty weights");
  }

  let totalWeight = 0n;
  for (const weight of weights) {
    if (weight < 0n) {
      throw new RangeError("Split weights must be non-negative");
    }
    totalWeight += weight;
  }
  if (totalWeight === 0n) {
    throw new RangeError("Sum of split weights must be positive");
  }

  const negative = totalCents < 0n;
  const absTotal = negative ? -totalCents : totalCents;

  const entries = weights.map((weight, index) => {
    const scaled = absTotal * weight;
    return {
      index,
      quotient: scaled / totalWeight,
      remainder: scaled % totalWeight,
    };
  });

  let allocated = 0n;
  for (const entry of entries) {
    allocated += entry.quotient;
  }

  let leftover = absTotal - allocated;

  const byRemainder = [...entries].toSorted((a, b) => {
    if (b.remainder !== a.remainder) {
      return b.remainder > a.remainder ? 1 : -1;
    }
    return a.index - b.index;
  });

  const shares = Array.from({ length: weights.length }, () => 0n);
  for (const entry of entries) {
    shares[entry.index] = entry.quotient;
  }

  for (const entry of byRemainder) {
    if (leftover <= 0n) {
      break;
    }
    shares[entry.index] = (shares[entry.index] ?? 0n) + 1n;
    leftover -= 1n;
  }

  if (negative) {
    return shares.map((share) => (share === 0n ? 0n : -share));
  }
  return shares;
}

/** Splits `totalCents` into `count` equal shares whose sum equals `totalCents`. */
export function allocateEqualSplitCents(
  totalCents: Cents,
  count: number,
): Cents[] {
  if (!Number.isInteger(count) || count <= 0) {
    throw new RangeError("Split count must be a positive integer");
  }
  const weights = Array.from({ length: count }, () => 1n);
  return allocateSplitCents(totalCents, weights);
}

/**
 * Computes `partCents / wholeCents` in integer basis points (10000 = 100.00%).
 * Returns 0 when `wholeCents === 0n`.
 */
export function ratioBps(partCents: Cents, wholeCents: Cents): number {
  if (wholeCents === 0n) {
    return 0;
  }
  const sign = partCents < 0n === wholeCents < 0n ? 1n : -1n;
  const absPart = absCents(partCents);
  const absWhole = absCents(wholeCents);
  const bps = divideRoundHalfUp(absPart * 10_000n, absWhole);
  return Number(sign * bps);
}
