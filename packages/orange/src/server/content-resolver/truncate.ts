/** Cuts text, dropping NULs and half-cut emoji, which PostgreSQL rejects. */
export function truncateText(value: string, maxChars: number): string {
  return value
    .replaceAll("\0", "")
    .slice(0, maxChars)
    .replace(/[\uD800-\uDBFF]$/u, "");
}
