/** Quote one literal POSIX shell argument, including embedded apostrophes. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}
