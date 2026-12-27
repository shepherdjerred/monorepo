/**
 * Internal helpers for `hints.txt` line parsing and rule matching.
 * Pure TypeScript — zero DB, DOM, or React dependencies.
 */

import type { CategoryType } from "./budget-types.ts";
import type { Cents } from "./money.ts";

export type RuleMatchField =
  | "merchant"
  | "original_statement"
  | "notes"
  | "account"
  | "amount";

export type RuleMatchOperator =
  | "equals"
  | "contains"
  | "regex"
  | "starts_with"
  | "range";

export type CategorizationRuleDef = {
  readonly id: string;
  readonly name: string;
  readonly priority: number;
  readonly isEnabled: boolean;
  readonly matchField: RuleMatchField;
  readonly matchOperator: RuleMatchOperator;
  readonly matchPattern: string;
  readonly minAmountCents?: Cents | null;
  readonly maxAmountCents?: Cents | null;
  readonly targetCategoryId?: string | null;
  readonly targetMerchantName?: string | null;
  readonly addTags?: readonly string[];
  readonly setNeedsReview?: boolean | null;
};

export type RuleEvaluationTransaction = {
  readonly merchantName: string;
  readonly originalStatement?: string | null;
  readonly notes?: string | null;
  readonly accountName: string;
  readonly amountCents: Cents;
  readonly currentCategoryId?: string | null;
  readonly currentCategoryType?: CategoryType | null;
  readonly existingTags?: readonly string[];
};

export type ParsedHintRule = {
  readonly lineNumber: number;
  readonly matchField: Exclude<RuleMatchField, "amount">;
  readonly matchOperator: Exclude<RuleMatchOperator, "range">;
  readonly matchPattern: string;
  readonly targetCategoryName: string;
  readonly addTags: readonly string[];
};

export type HintsParseError = {
  readonly lineNumber: number;
  readonly rawLine: string;
  readonly reason: string;
};

const FIELD_PREFIX_MAP: Readonly<
  Record<string, Exclude<RuleMatchField, "amount">>
> = {
  merchant: "merchant",
  statement: "original_statement",
  original_statement: "original_statement",
  notes: "notes",
  account: "account",
};

const REGEX_LITERAL_PATTERN = /^\/(?<body>.+)\/[a-z]*$/;

function matchesAmountRange(
  amountCents: Cents,
  minAmountCents: Cents | null | undefined,
  maxAmountCents: Cents | null | undefined,
): boolean {
  if (
    minAmountCents !== undefined &&
    minAmountCents !== null &&
    amountCents < minAmountCents
  ) {
    return false;
  }
  if (
    maxAmountCents !== undefined &&
    maxAmountCents !== null &&
    amountCents > maxAmountCents
  ) {
    return false;
  }
  return true;
}

function getFieldText(
  tx: RuleEvaluationTransaction,
  field: Exclude<RuleMatchField, "amount">,
): string {
  switch (field) {
    case "merchant":
      return tx.merchantName;
    case "original_statement":
      return tx.originalStatement ?? "";
    case "notes":
      return tx.notes ?? "";
    case "account":
      return tx.accountName;
  }
}

export function matchesRule(
  tx: RuleEvaluationTransaction,
  rule: CategorizationRuleDef,
): boolean {
  if (
    !matchesAmountRange(
      tx.amountCents,
      rule.minAmountCents,
      rule.maxAmountCents,
    )
  ) {
    return false;
  }

  if (rule.matchField === "amount") {
    return rule.matchOperator === "range";
  }

  const rawValue = getFieldText(tx, rule.matchField);
  const valueLower = rawValue.toLowerCase();
  const patternLower = rule.matchPattern.toLowerCase();

  switch (rule.matchOperator) {
    case "equals":
      return valueLower === patternLower;
    case "contains":
      return valueLower.includes(patternLower);
    case "starts_with":
      return valueLower.startsWith(patternLower);
    case "regex":
      return new RegExp(rule.matchPattern, "i").test(rawValue);
    case "range":
      return false;
  }
}

function parseHintFieldPrefix(lhs: string): {
  readonly matchField: Exclude<RuleMatchField, "amount">;
  readonly patternPart: string;
} {
  const colonIndex = lhs.indexOf(":");
  if (colonIndex > 0) {
    const prefix = lhs.slice(0, colonIndex).trim().toLowerCase();
    const mapped = FIELD_PREFIX_MAP[prefix];
    if (mapped !== undefined) {
      return {
        matchField: mapped,
        patternPart: lhs.slice(colonIndex + 1).trim(),
      };
    }
  }
  return { matchField: "merchant", patternPart: lhs };
}

function parseHintOperator(patternPart: string):
  | {
      readonly ok: true;
      readonly matchOperator: Exclude<RuleMatchOperator, "range">;
      readonly matchPattern: string;
    }
  | { readonly ok: false; readonly reason: string } {
  const regexMatch = REGEX_LITERAL_PATTERN.exec(patternPart);
  if (regexMatch?.groups?.["body"] !== undefined) {
    const body = regexMatch.groups["body"];
    try {
      const compiled = new RegExp(body, "i");
      return {
        ok: true,
        matchOperator: "regex",
        matchPattern: compiled.source,
      };
    } catch {
      return { ok: false, reason: `Invalid regex pattern: "${body}"` };
    }
  }
  if (patternPart.startsWith("=") && patternPart.length > 1) {
    return {
      ok: true,
      matchOperator: "equals",
      matchPattern: patternPart.slice(1).trim(),
    };
  }
  if (patternPart.startsWith("^") && patternPart.length > 1) {
    return {
      ok: true,
      matchOperator: "starts_with",
      matchPattern: patternPart.slice(1).trim(),
    };
  }
  return { ok: true, matchOperator: "contains", matchPattern: patternPart };
}

function parseHintTarget(rhs: string): {
  readonly targetCategoryName: string;
  readonly addTags: readonly string[];
} {
  if (rhs.endsWith("]")) {
    const openIdx = rhs.lastIndexOf("[");
    if (openIdx > 0) {
      const targetCategoryName = rhs.slice(0, openIdx).trim();
      const rawTags = rhs.slice(openIdx + 1, -1);
      const addTags = rawTags
        .split(",")
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0);
      return { targetCategoryName, addTags };
    }
  }
  return { targetCategoryName: rhs, addTags: [] };
}

export function parseSingleHintLine(
  rawLine: string,
  lineNumber: number,
):
  | { readonly kind: "skip" }
  | { readonly kind: "rule"; readonly rule: ParsedHintRule }
  | { readonly kind: "error"; readonly error: HintsParseError } {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#")) {
    return { kind: "skip" };
  }

  const arrowIndex = trimmed.includes("=>")
    ? trimmed.indexOf("=>")
    : trimmed.indexOf("->");
  if (arrowIndex === -1) {
    return {
      kind: "error",
      error: { lineNumber, rawLine, reason: "Missing '=>' or '->' separator" },
    };
  }

  const lhs = trimmed.slice(0, arrowIndex).trim();
  const rhs = trimmed.slice(arrowIndex + 2).trim();
  if (lhs.length === 0 || rhs.length === 0) {
    return {
      kind: "error",
      error: {
        lineNumber,
        rawLine,
        reason: "Both match pattern and target category are required",
      },
    };
  }

  const { matchField, patternPart } = parseHintFieldPrefix(lhs);
  if (patternPart.length === 0) {
    return {
      kind: "error",
      error: {
        lineNumber,
        rawLine,
        reason: "Empty match pattern after field prefix",
      },
    };
  }

  const op = parseHintOperator(patternPart);
  if (!op.ok) {
    return { kind: "error", error: { lineNumber, rawLine, reason: op.reason } };
  }

  const { targetCategoryName, addTags } = parseHintTarget(rhs);
  return {
    kind: "rule",
    rule: {
      lineNumber,
      matchField,
      matchOperator: op.matchOperator,
      matchPattern: op.matchPattern,
      targetCategoryName,
      addTags,
    },
  };
}
