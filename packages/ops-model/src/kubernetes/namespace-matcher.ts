function escapeRegex(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/** A regular expression that matches exactly the given names. */
export function alternation(values: readonly string[]): string {
  return values.map((value) => escapeRegex(value)).join("|");
}

/** The LogQL and PromQL label matcher for any of the namespaces. */
export function namespaceMatcher(namespaces: readonly string[]): string {
  return `namespace=~"${alternation(namespaces)}"`;
}
