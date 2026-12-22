import {
  ProviderSchema,
  isValidModelId,
  toJsonObject,
  type JsonObject,
  type Provider,
} from "./release-rules.ts";

export const MODELS_DEV = "https://models.dev/api.json";
export const LITELLM =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

export function indexModelsDev(
  raw: JsonObject,
  vendor: string,
): Map<string, JsonObject> {
  const models = toJsonObject(toJsonObject(raw[vendor])?.["models"]) ?? {};
  const results = new Map<string, JsonObject>();
  for (const [id, rawRow] of Object.entries(models)) {
    const row = toJsonObject(rawRow);
    if (row?.["id"] === id && isValidModelId(id)) results.set(id, row);
  }
  return results;
}

export function indexLiteLlm(
  raw: JsonObject,
  vendor: string,
): Map<string, JsonObject> {
  const results = new Map<string, JsonObject>();
  const prefix = `${vendor}/`;
  for (const [key, rawRow] of Object.entries(raw)) {
    const row = toJsonObject(rawRow);
    if (row?.["litellm_provider"] !== vendor) continue;
    const id = key.startsWith(prefix) ? key.slice(prefix.length) : key;
    if (isValidModelId(id) && (key === id || !results.has(id))) {
      results.set(id, row);
    }
  }
  return results;
}

export function released(row: JsonObject, today: string): boolean {
  const date = row["release_date"];
  return (
    typeof date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/u.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date &&
    date <= today &&
    (row["status"] === undefined || row["status"] === "stable")
  );
}

export function confirmedStable(
  row: JsonObject | undefined,
  today: string,
): boolean {
  return row?.["status"] === "stable" && released(row, today);
}

export function addToCatalog(
  catalogText: string,
  additions: Record<string, JsonObject>,
): string {
  if (Object.keys(additions).length === 0) return catalogText;
  return `${catalogText.trimEnd().slice(0, -1).trimEnd()},\n${JSON.stringify(additions, null, 2).slice(2)}\n`;
}

export function parseCatalogEntries(catalogText: string): {
  catalog: Map<string, JsonObject>;
  providers: Set<Provider>;
} {
  const rawCatalog = toJsonObject(JSON.parse(catalogText) as unknown);
  if (rawCatalog === undefined || Object.keys(rawCatalog).length === 0) {
    throw new Error("The shared catalog must be a nonempty object");
  }
  const catalog = new Map<string, JsonObject>();
  const providers = new Set<Provider>();
  for (const [id, raw] of Object.entries(rawCatalog)) {
    const entry = toJsonObject(raw);
    const parsedProvider = ProviderSchema.safeParse(entry?.["provider"]);
    if (entry?.["id"] !== id || !parsedProvider.success) {
      throw new Error(`Invalid shared catalog entry for ${id}`);
    }
    catalog.set(id, entry);
    providers.add(parsedProvider.data);
  }
  return { catalog, providers };
}

export async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(
      `Release source ${url} returned HTTP ${String(response.status)}`,
    );
  }
  return response.json();
}
