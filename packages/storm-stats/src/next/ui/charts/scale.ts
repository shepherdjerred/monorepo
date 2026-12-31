/** The maths shared by the charts' value axes and labels. */

const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** How a chart writes a value unless it is told otherwise. */
export function formatValue(value: number): string {
  return NUMBER.format(value);
}

/**
 * Round steps (1, 2 or 5 times a power of ten) from zero, or below it, to at
 * least the largest value. Whole-number data never gets fractions, and no step
 * is finer than a tenth, so compact labels never repeat.
 */
export function axisTicks(values: readonly number[], intervals = 4): number[] {
  let low = 0;
  let high = 0;
  let whole = true;
  for (const value of values) {
    if (!Number.isFinite(value))
      throw new TypeError(`A chart value must be finite, not ${String(value)}`);
    low = Math.min(low, value);
    high = Math.max(high, value);
    whole &&= Number.isInteger(value);
  }
  if (low === high) high = 1;
  const rough = Math.max((high - low) / intervals, whole ? 1 : 0.1);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5].find((unit) => unit * power >= rough) ?? 10) * power;
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  return Array.from({ length: last - first + 1 }, (_, index) =>
    Number(((first + index) * step).toPrecision(12)),
  );
}

/**
 * Which of `count` positions get a label: evenly spaced, `spacing` pixels apart
 * or more, always including the latest.
 */
export function labelledIndices(
  count: number,
  width: number,
  spacing = 60,
): number[] {
  const room = Math.max(2, Math.floor(width / spacing));
  const stride = Math.max(1, Math.ceil(count / room));
  return Array.from(
    { length: Math.ceil(count / stride) },
    (_, index) => ((count - 1) % stride) + index * stride,
  );
}
