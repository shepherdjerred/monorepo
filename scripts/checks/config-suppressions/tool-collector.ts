/**
 * The shape every non-oxlint collector shares: a tracked config file's text
 * in, its relaxations out. A collector works on text alone, so the same
 * function reads the working tree and the merge base's copy of a file.
 */

/** entry -> the reason the config itself states, or undefined. */
export type ToolEntries = ReadonlyMap<string, string | undefined>;

export type Collector = {
  /** The tool family, for the summary line. */
  readonly family: string;
  /** `git ls-files` pathspecs that find candidate files. */
  readonly pathspecs: readonly string[];
  /** Which tracked paths this collector reads. */
  readonly file: RegExp;
  readonly entries: (path: string, text: string) => ToolEntries;
};

/** Entries with no reason stated in the config. */
export function plain(entries: readonly string[]): ToolEntries {
  return new Map(entries.map((entry) => [entry, undefined]));
}

/** `sha256:<12 hex>` of a value too long or too free-form to key on. */
export function shortHash(value: string): string {
  const hash = new Bun.CryptoHasher("sha256").update(value).digest("hex");
  return `sha256:${hash.slice(0, 12)}`;
}

/** The array at `value`, or none; a scalar counts as one element. */
export function list(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** The string elements of a list, as given. */
export function strings(value: unknown): string[] {
  return list(value).map((item) => {
    if (typeof item !== "string") {
      throw new TypeError(`expected a string, found ${JSON.stringify(item)}`);
    }
    return item;
  });
}

/** A plain object's entries, or none. */
export function fields(value: unknown): [string, unknown][] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return [];
  }
  return Object.entries(value);
}

/** The field at `key` of a plain object. */
export function field(value: unknown, key: string): unknown {
  return fields(value).find(([name]) => name === key)?.[1];
}
