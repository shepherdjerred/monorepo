import { z } from "zod";
import type { SettingValue, Snapshot } from "#account/contract.ts";

const rawCatalog: unknown = await Bun.file(
  new URL("../../../the-storm/contracts/player-settings.json", import.meta.url),
).json();

const Category = z.strictObject({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  icon: z.string(),
});
const Definition = z.strictObject({
  key: z.string(),
  module: z.string(),
  category: z.string(),
  label: z.string(),
  description: z.string(),
  permission: z.string().optional(),
  web: z.boolean(),
});
const Setting = z.discriminatedUnion("type", [
  Definition.extend({ type: z.literal("bool"), default: z.boolean() }),
  Definition.extend({
    type: z.literal("enum"),
    default: z.string(),
    values: z
      .array(z.strictObject({ id: z.string(), label: z.string() }))
      .min(1),
  }),
  Definition.extend({
    type: z.literal("int"),
    default: z.int(),
    min: z.int(),
    max: z.int(),
  }),
]);

export type SettingDefinition = z.infer<typeof Setting>;

const catalog = z
  .strictObject({
    version: z.literal(1),
    categories: z.array(Category),
    shortcuts: z.array(
      z.strictObject({
        module: z.string(),
        command: z.string(),
        label: z.string(),
        description: z.string(),
        icon: z.string(),
      }),
    ),
    settings: z.array(Setting),
  })
  .parse(rawCatalog);

const categories = new Map(
  catalog.categories.map((category) => [category.id, category]),
);
const all = new Map(catalog.settings.map((setting) => [setting.key, setting]));
if (
  categories.size !== catalog.categories.length ||
  all.size !== catalog.settings.length
) {
  throw new Error("Duplicate player settings catalog entry");
}

export function accepts(
  definition: SettingDefinition,
  value: SettingValue,
): boolean {
  switch (definition.type) {
    case "bool":
      return typeof value === "boolean";
    case "enum":
      return definition.values.some((option) => option.id === value);
    case "int":
      return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= definition.min &&
        value <= definition.max
      );
  }
}

export const webSettings = new Map<string, SettingDefinition>();
for (const setting of catalog.settings) {
  if (
    !categories.has(setting.category) ||
    !setting.key.startsWith(`${setting.module}.`) ||
    !accepts(setting, setting.default)
  ) {
    throw new Error(`Invalid player settings catalog entry: ${setting.key}`);
  }
  if (setting.web) webSettings.set(setting.key, setting);
}

export const webCategories = catalog.categories
  .map(({ id, label }) => ({
    id,
    label,
    settings: [...webSettings.values()].filter(
      (setting) => setting.category === id,
    ),
  }))
  .filter((category) => category.settings.length > 0);

/** Why the catalog refuses a snapshot, naming the setting but not its value. */
export function snapshotProblem(snapshot: Snapshot): string | null {
  for (const [key, entry] of Object.entries(snapshot.settings)) {
    const definition = webSettings.get(key);
    if (definition === undefined) return `unknown setting ${key}`;
    if (entry.status === "available" && !accepts(definition, entry.value)) {
      return `unaccepted value for ${key}`;
    }
  }
  return null;
}
