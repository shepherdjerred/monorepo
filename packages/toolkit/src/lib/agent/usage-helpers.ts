import { constants, Database } from "bun:sqlite";
import { stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  MODELS,
  costForTextUsageInCatalog,
  type Catalog,
} from "@shepherdjerred/llm-models";
import { z } from "zod";

const RecordSchema = z.record(z.string(), z.unknown());

export function parseRecord(value: unknown): Record<string, unknown> | null {
  const parsed = RecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export type UsageCounts = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly cachedInputTokens: number;
  readonly reasoningTokens: number;
};

export type UsageCost = {
  readonly costUsd: number | null;
  readonly costComplete: boolean;
  readonly costReported?: boolean;
};

export type UsageEventEntry = {
  readonly occurredAt: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly cachedInputTokens: number;
  readonly reasoningTokens: number;
  readonly costUsd: number | null;
  readonly costComplete: boolean;
  readonly costReported?: boolean;
};

export type UsageFieldLocation = {
  readonly filePath: string;
  readonly lineNumber: number;
};

function hasBillableTokens(usage: UsageCounts): boolean {
  return (
    usage.inputTokens > 0 ||
    usage.outputTokens > 0 ||
    usage.cacheReadTokens > 0 ||
    usage.cacheCreationTokens > 0
  );
}

export function catalogCost(
  candidates: readonly string[],
  usage: UsageCounts,
  models: Catalog = MODELS,
  at?: string,
): UsageCost {
  for (const candidate of candidates) {
    const cost = costForTextUsageInCatalog(models, candidate, {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheCreationTokens,
      cachedInputTokens: usage.cachedInputTokens,
      ...(at === undefined ? {} : { at }),
    });
    if (cost !== undefined) {
      return { costUsd: cost, costComplete: true };
    }
  }
  return { costUsd: null, costComplete: !hasBillableTokens(usage) };
}

export function pricingCatalogFingerprint(models: Catalog = MODELS): string {
  const entries = Object.keys(models)
    .toSorted()
    .map(
      (id) =>
        [
          id,
          models[id]?.pricing ?? null,
          models[id]?.pricingPeriods ?? null,
        ] as const,
    );
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(entries))
    .digest("hex");
}

export function resolveKimiModelCandidates(model: string): readonly string[] {
  const bare = model.replace(/^kimi-code\//u, "");
  const api = bare.startsWith("kimi-") ? bare : `kimi-${bare}`;
  return [...new Set([model, api])];
}

function validatedUsageNumber(
  source: string,
  value: unknown,
  key: string,
  location: UsageFieldLocation,
): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(
      `Malformed ${source} usage field "${key}" on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  return value;
}

export function requiredUsageNumber(
  source: string,
  usage: Record<string, unknown>,
  key: string,
  location: UsageFieldLocation,
): number {
  const value = usage[key];
  if (value === undefined) {
    throw new TypeError(
      `Missing required ${source} usage field "${key}" on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  return validatedUsageNumber(source, value, key, location);
}

export function optionalUsageNumber(
  source: string,
  usage: Record<string, unknown>,
  key: string,
  location: UsageFieldLocation,
): number {
  const value = usage[key];
  return value === undefined
    ? 0
    : validatedUsageNumber(source, value, key, location);
}

export function codexUsageCounts(
  usage: Record<string, unknown>,
  location: UsageFieldLocation,
): UsageCounts {
  return {
    inputTokens: requiredUsageNumber("Codex", usage, "input_tokens", location),
    outputTokens: requiredUsageNumber(
      "Codex",
      usage,
      "output_tokens",
      location,
    ),
    cacheReadTokens: 0,
    cacheCreationTokens: optionalUsageNumber(
      "Codex",
      usage,
      "cache_write_input_tokens",
      location,
    ),
    cachedInputTokens: optionalUsageNumber(
      "Codex",
      usage,
      "cached_input_tokens",
      location,
    ),
    reasoningTokens: optionalUsageNumber(
      "Codex",
      usage,
      "reasoning_output_tokens",
      location,
    ),
  };
}

export function usageEventEntry(
  occurredAt: string,
  model: string,
  usage: UsageCounts,
  cost: UsageCost,
): UsageEventEntry {
  return {
    occurredAt,
    model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    cachedInputTokens: usage.cachedInputTokens,
    reasoningTokens: usage.reasoningTokens,
    costUsd: cost.costUsd,
    costComplete: cost.costComplete,
    ...(cost.costReported === true ? { costReported: true } : {}),
  };
}

export type JsonLine = {
  readonly record: Record<string, unknown> | null;
  readonly location: UsageFieldLocation;
};

async function* textLines(filePath: string): AsyncGenerator<string> {
  const chunks = Bun.file(filePath)
    .stream()
    .pipeThrough(new TextDecoderStream());
  let pending = "";
  for await (const chunk of chunks) {
    const parts = `${pending}${chunk}`.split("\n");
    pending = parts.pop() ?? "";
    yield* parts;
  }
  if (pending.length > 0) {
    yield pending;
  }
}

export async function* jsonLines(
  source: string,
  filePath: string,
): AsyncGenerator<JsonLine> {
  let lineNumber = 0;
  for await (const line of textLines(filePath)) {
    lineNumber += 1;
    if (line.trim().length === 0) {
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch (error) {
      throw new Error(
        `Malformed ${source} transcript line ${String(lineNumber)} in ${filePath}`,
        { cause: error },
      );
    }
    yield { record: parseRecord(value), location: { filePath, lineNumber } };
  }
}

export function epochTimestamp(
  value: unknown,
  unitsPerMs: number,
  context: {
    readonly source: string;
    readonly label: string;
    readonly location: UsageFieldLocation;
  },
): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    const { source, label, location } = context;
    throw new TypeError(
      `${source} ${label} has a missing or invalid timestamp on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  return new Date(Math.floor(value / unitsPerMs)).toISOString();
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

export function rows<T extends z.ZodType>(
  database: Database,
  sql: string,
  schema: T,
  values: readonly (string | number)[] = [],
): z.infer<T>[] {
  const statement = database.prepare(sql);
  try {
    return statement.all(...values).map((row: unknown) => schema.parse(row));
  } finally {
    statement.finalize();
  }
}

function isCantOpen(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("SQLITE_CANTOPEN") ||
    message.toLocaleLowerCase().includes("unable to open database file")
  );
}

export async function readImmutableDatabase(
  filePath: string,
  label: string,
): Promise<Database> {
  let ordinary: Database | null = null;
  try {
    ordinary = new Database(filePath, { readonly: true, strict: true });
    ordinary.query("SELECT 1").get();
    return ordinary;
  } catch (error: unknown) {
    ordinary?.close();
    if (!isCantOpen(error)) {
      throw error;
    }
    try {
      const wal = await stat(`${filePath}-wal`);
      if (wal.size > 0) {
        throw new Error(
          `${label} database cannot be opened read-only while its live WAL is present: ${filePath}-wal`,
          { cause: error },
        );
      }
    } catch (walError: unknown) {
      const code = z
        .object({ code: z.string().optional() })
        .safeParse(walError);
      if (!code.success || code.data.code !== "ENOENT") {
        throw walError;
      }
    }
    const immutableUrl = pathToFileURL(filePath);
    immutableUrl.searchParams.set("immutable", "1");
    return new Database(
      immutableUrl.href,
      constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI,
    );
  }
}

export function kimiSessionsDir(home: string): string {
  return path.join(home, ".kimi-code/sessions");
}

export function museRoot(home: string): string {
  return path.join(home, ".local/share/muse");
}
