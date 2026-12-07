import { normalizeFilePath, type SecurityLane } from "#shared/contract.ts";

/**
 * Derive a deterministic point key from lane, file path, and optional symbol.
 */
export function derivePointKey(
  lane: SecurityLane,
  filePath: string,
  symbol?: string | null,
): string {
  const path = normalizeFilePath(filePath);
  const trimmedSymbol = symbol?.trim();
  return trimmedSymbol !== undefined && trimmedSymbol !== ""
    ? `${lane}:${path}#${trimmedSymbol}`
    : `${lane}:${path}`;
}

/**
 * Convert a human name or path segment into a lowercase kebab-case slug.
 */
export function slugify(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 100)
    .replaceAll(/-+$/gu, "");
  return slug === "" ? "item" : slug;
}
