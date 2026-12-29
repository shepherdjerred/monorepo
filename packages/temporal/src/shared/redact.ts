import { z } from "zod/v4";

/**
 * Replace every occurrence of every secret in `tokens` with `***`.
 *
 * Tokens shorter than 8 chars are skipped — they generate too many false
 * positives in URLs, log fragments, and plain English. Empty / undefined
 * entries are also skipped, so callers can pass `Bun.env["FOO"]` directly
 * without null-checking.
 *
 * Used by native agent SDK activity wrappers to scrub diagnostic output
 * (which can contain headers like `Authorization: Bearer <token>`) before it
 * lands in Loki.
 */
export function redactSecrets(
  text: string,
  tokens: readonly (string | undefined)[],
): string {
  let result = text;
  for (const token of tokens) {
    if (token === undefined || token.length < 8) continue;
    result = result.replaceAll(token, "***");
  }
  return result;
}

/** Recursively redact every string leaf inside a JSON-like payload. */
export function redactPayloadStrings(
  value: unknown,
  redact: (value: string) => string,
): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) {
    return value.map((entry) => redactPayloadStrings(entry, redact));
  }
  const record = z.record(z.string(), z.unknown()).safeParse(value);
  if (!record.success) return value;
  return Object.fromEntries(
    Object.entries(record.data).map(([key, entry]) => [
      key,
      redactPayloadStrings(entry, redact),
    ]),
  );
}
