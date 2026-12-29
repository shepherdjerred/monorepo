/**
 * Several filter values as the text of one URL parameter: `a,b`. A comma or
 * backslash inside a value gets a backslash before it.
 */
import { z } from "zod";

export function joinValues(values: readonly string[]): string {
  return values
    .map((value) => value.replaceAll(/[\\,]/gu, String.raw`\$&`))
    .join(",");
}

export function splitValues(text: string): string[] {
  return (text.match(/(?:\\.|[^\\,])+/gsu) ?? []).map((part) =>
    part.replaceAll(/\\(.)/gsu, "$1"),
  );
}

/** Adds the value, or takes it out. The order is fixed, so requests match. */
export function toggleValue(
  values: readonly string[],
  value: string,
): string | undefined {
  const next = values.includes(value)
    ? values.filter((entry) => entry !== value)
    : [...values, value].toSorted();
  return next.length === 0 ? undefined : joinValues(next);
}

/**
 * Reads the parameter, once or repeated. Values that the filter does not know
 * are dropped; with none left, the parameter counts as absent.
 */
export function valueListOf<T extends z.ZodType<string>>(value: T) {
  const plain = z.union([z.string(), z.number(), z.boolean()]);
  return z
    .union([plain.transform(String), z.array(plain.transform(String))])
    .transform((raw): z.output<T>[] | undefined => {
      const texts = (typeof raw === "string" ? [raw] : raw).flatMap((text) =>
        splitValues(text),
      );
      const known = [...new Set(texts)].flatMap((text) => {
        const parsed = value.safeParse(text);
        return parsed.success ? [parsed.data] : [];
      });
      return known.length === 0 ? undefined : known.toSorted();
    });
}
