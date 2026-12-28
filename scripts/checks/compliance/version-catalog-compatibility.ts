import { z } from "zod";
import {
  changedFiles,
  resolveChangeBase,
  textAt,
  type Environment,
} from "../../tools/change-scope.ts";

const catalog = "packages/version-catalog/src/catalog.json";
const schema = "packages/version-catalog/src/schema.json";

// Delivery reads the incoming catalog before it can roll out a new reader.
// Inspect the committed JSON Schema as data, never the proposed parser.
const property = z.object({});
const reader = z.object({
  type: z.literal("object"),
  properties: z.object({
    entries: z.object({
      type: z.literal("array"),
      items: z.object({
        type: z.literal("object"),
        additionalProperties: z.literal(false),
        properties: z
          .object({ name: property, value: property })
          .catchall(property),
      }),
    }),
  }),
});

function fields(text: string | undefined, revision: string): Set<string> {
  if (text === undefined) throw new Error(`Missing ${schema} at ${revision}`);
  try {
    const { items } = reader.parse(JSON.parse(text)).properties.entries;
    return new Set(Object.keys(items.properties));
  } catch (error: unknown) {
    throw new Error(
      `Cannot read strict entry properties from ${schema} at ${revision}`,
      { cause: error },
    );
  }
}

const document = z.object({ entries: z.array(z.unknown()).min(1) });
const entry = z.object({ name: z.string().min(1), value: z.string().min(1) });

function unsupported(
  entries: readonly unknown[],
  supported: ReadonlySet<string>,
) {
  const missing = new Map<string, string[]>();
  for (const item of entries) {
    // Inspect the original keys because parsing strips unknown properties.
    if (typeof item !== "object" || item === null)
      throw new Error("Invalid catalog entry");
    const { name } = entry.parse(item);
    for (const key of Object.keys(item)) {
      if (supported.has(key)) continue;
      const names = missing.get(key) ?? [];
      names.push(name);
      missing.set(key, names);
    }
  }
  return missing;
}

async function checkEntries(root: string, supported: ReadonlySet<string>) {
  try {
    const { entries } = document.parse(
      await Bun.file(`${root}/${catalog}`).json(),
    );
    return unsupported(entries, supported);
  } catch (error: unknown) {
    throw new Error(`Cannot check entries in ${catalog}`, { cause: error });
  }
}

export async function collectVersionCatalogCompatibilityErrors(
  root: string,
  env: Environment = Bun.env,
): Promise<string[]> {
  const base = await resolveChangeBase("compliance-check", root, env);
  const changed = await changedFiles(root, base, [catalog, schema]);
  // A schema-only release must leave the next check a readable contract.
  if (changed.has(schema))
    fields(await Bun.file(`${root}/${schema}`).text(), "candidate");
  if (!changed.has(catalog)) return [];

  const revision = base.slice(0, 10);
  const supported = fields(await textAt(root, base, schema), revision);
  const missing = await checkEntries(root, supported);
  return [...missing].map(
    ([key, names]) =>
      `${catalog} uses field ${JSON.stringify(key)} on ${names.join(", ")}. The strict entry schema at ${revision} rejects it. Land reader support first, verify Delivery has deployed it, then submit the catalog values separately.`,
  );
}
