import { z } from "zod";

export const ISSUE_IDENTIFIER_PREFIX = "ERR-";

export function formatIssueIdentifier(number: number): string {
  return `${ISSUE_IDENTIFIER_PREFIX}${String(number)}`;
}

export function parseIssueIdentifier(raw: string): number | null {
  const match = /^err-([1-9]\d*)$/iu.exec(raw.trim());
  if (match?.[1] === undefined) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export const IssueIdentifierSchema = z
  .string()
  .regex(/^ERR-[1-9]\d*$/u, "Expected issue identifier like ERR-42");

export const IssueRefSchema = z
  .string()
  .trim()
  .refine(
    (value) =>
      z.uuid().safeParse(value).success || parseIssueIdentifier(value) !== null,
    "Expected issue UUID or identifier like ERR-42",
  );
