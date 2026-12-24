/**
 * The catalog's price fields, as text. Hub does not own their schema, so a
 * field it does not know is still listed, under its own name.
 */
import { z } from "zod";

const RecordSchema = z.record(z.string(), z.unknown());
type Pricing = z.infer<typeof RecordSchema>;

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

type Unit = "tokens" | "times" | "count" | "seconds" | "request" | "hour";

const PER_MILLION = " / 1M tokens";
const FIELDS: Readonly<Record<string, readonly [label: string, unit: Unit]>> = {
  input: ["Input", "tokens"],
  cachedInput: ["Cached input", "tokens"],
  cacheRead: ["Cache read", "tokens"],
  cacheWrite: ["Cache write", "tokens"],
  output: ["Output", "tokens"],
  audioInput: ["Audio input", "tokens"],
  cachedAudioInput: ["Cached audio input", "tokens"],
  audioOutput: ["Audio output", "tokens"],
  inputPerMillionTokens: ["Input", "tokens"],
  textInputPerMillionTokens: ["Text input", "tokens"],
  audioOutputPerMillionTokens: ["Audio output", "tokens"],
  perHourUsd: ["Audio", "hour"],
  minBillableSeconds: ["Shortest billed audio", "seconds"],
  "serverToolPricing.webSearchPerRequest": ["Web search", "request"],
  "longContextSurcharge.thresholdInputTokens": ["Long prompt, above", "count"],
  "longContextSurcharge.inputMultiplier": ["Long prompt, input", "times"],
  "longContextSurcharge.outputMultiplier": ["Long prompt, output", "times"],
};
/** Groups whose members share one meaning, such as every cache lifetime. */
const GROUPS: Readonly<
  Record<string, readonly [label: (key: string) => string, unit: Unit]>
> = {
  cacheWriteByTtl: [(ttl) => `Cache write, kept ${ttl}`, "tokens"],
  serviceTierMultipliers: [(tier) => `Whole request, ${tier} tier`, "times"],
};

function amount(value: number, unit: Unit): string {
  switch (unit) {
    case "tokens":
      return `${usd.format(value)}${PER_MILLION}`;
    case "times":
      return `× ${String(value)}`;
    case "count":
      return `${value.toLocaleString("en-US")} input tokens`;
    case "seconds":
      return `${String(value)} seconds`;
    case "request":
      return `${usd.format(value)} a request`;
    case "hour":
      return `${usd.format(value)} an hour`;
  }
}

function leaves(record: Pricing, prefix = ""): (readonly [string, unknown])[] {
  return Object.entries(record).flatMap(([key, value]) => {
    const nested = RecordSchema.safeParse(value);
    return nested.success
      ? leaves(nested.data, `${prefix}${key}.`)
      : [[`${prefix}${key}`, value] as const];
  });
}

function raw(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export type PriceRow = { readonly label: string; readonly value: string };

export function priceRows(pricing: Pricing): PriceRow[] {
  return leaves(pricing)
    .filter(([path]) => path !== "modality")
    .map(([path, value]) => {
      const [group = "", member = ""] = path.split(".");
      const grouped = GROUPS[group];
      const known =
        grouped === undefined
          ? FIELDS[path]
          : ([grouped[0](member), grouped[1]] as const);
      if (path === "perImage" && typeof value === "number") {
        return { label: "Image", value: `${usd.format(value)} each` };
      }
      if (path === "perMillionInputChars" && typeof value === "number") {
        return { label: "Text", value: `${usd.format(value)} / 1M characters` };
      }
      return known === undefined || typeof value !== "number"
        ? { label: path, value: raw(value) }
        : { label: known[0], value: amount(value, known[1]) };
    });
}

export type Headline = {
  readonly text: string;
  readonly unit: string;
  /** For sorting; null when there is nothing comparable. */
  readonly input: number | null;
};

function price(value: unknown): string {
  return typeof value === "number" ? usd.format(value) : "—";
}

/** The one line that a table has room for. */
export function headlinePrice(pricing: Pricing | null | undefined): Headline {
  if (pricing == null) {
    return { text: "No price", unit: "cost is unknown", input: null };
  }
  switch (pricing["modality"]) {
    case "text":
      return {
        text: [
          pricing["input"],
          pricing["cachedInput"] ?? pricing["cacheRead"],
          pricing["output"],
        ]
          .map((value) => price(value))
          .join(" / "),
        unit: "per 1M tokens",
        input: typeof pricing["input"] === "number" ? pricing["input"] : null,
      };
    case "free":
      return { text: "Free", unit: "no charge", input: 0 };
    default: {
      const first = priceRows(pricing)[0];
      return {
        text: first?.value ?? "No price",
        unit: first?.label.toLowerCase() ?? "cost is unknown",
        input: null,
      };
    }
  }
}

const PeriodSchema = z.object({
  effectiveFrom: z.string().optional(),
  effectiveUntil: z.string().optional(),
  pricing: RecordSchema,
});

type PricePeriod = {
  readonly title: string;
  readonly rows: readonly PriceRow[];
};

/** Prices that apply, or applied, only between two days. */
export function pricePeriods(
  periods: readonly Pricing[] | undefined,
): PricePeriod[] {
  return (periods ?? []).map((period) => {
    const parsed = PeriodSchema.safeParse(period);
    if (!parsed.success)
      return { title: "Other prices", rows: priceRows(period) };
    const { effectiveFrom: from, effectiveUntil: until, pricing } = parsed.data;
    const title = [
      from === undefined ? null : `from ${from.slice(0, 10)}`,
      until === undefined ? null : `until ${until.slice(0, 10)}`,
    ]
      .filter((part) => part !== null)
      .join(" ");
    return {
      title: title === "" ? "Other prices" : `Prices ${title} (UTC)`,
      rows: priceRows(pricing),
    };
  });
}
