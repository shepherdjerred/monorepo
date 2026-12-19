/**
 * Every way an `oxlint.config.ts` relaxes the shared preset, as one string
 * per relaxation. The config is imported and compared with the preset it was
 * built from, so constants and helpers in the config are seen through.
 *
 * Entry forms (`<glob>` is `*` for the config's top-level rules):
 *
 * - `off <rule> @ <glob>`: a rule the preset enables is switched off;
 * - `downgrade <rule> @ <glob>`: lowered from error to warn;
 * - `options <rule> <json> @ <glob>`: same severity, different options (the
 *   options JSON, or `sha256:<12 hex>` when it is longer than 80 characters);
 * - `removed-by-option <rule> @ *`: a preset option dropped a preset rule;
 * - `ignore <pattern>`: an ignore pattern the preset does not have;
 * - `exclude-files <glob> @ <files>`: files an override leaves out, so the
 *   preset's rules for them stand in for the override's;
 * - `setting <path> <json>`: a preset setting (`options`, `categories`,
 *   `plugins`, `jsPlugins`) changed or dropped.
 *
 * A stricter rule (higher severity, or a rule the preset never enabled)
 * yields no entry.
 */

import { z } from "zod";
import { byCodePoint } from "./judge.ts";

const RuleValueSchema = z.union([
  z.string(),
  z.number(),
  z.array(z.unknown()).min(1),
]);
const RulesSchema = z.record(z.string(), RuleValueSchema);
type Rules = z.infer<typeof RulesSchema>;

const OverrideSchema = z.looseObject({
  files: z.array(z.string()),
  excludeFiles: z.array(z.string()).optional(),
  rules: RulesSchema.optional(),
});

export const OxlintConfigSchema = z.looseObject({
  rules: RulesSchema.optional(),
  overrides: z.array(OverrideSchema).optional(),
  ignorePatterns: z.array(z.string()).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
  categories: z.record(z.string(), z.unknown()).optional(),
  plugins: z.array(z.string()).optional(),
  jsPlugins: z.array(z.unknown()).optional(),
});
export type OxlintConfig = z.infer<typeof OxlintConfigSchema>;

/** A preset variant, named by the `recommended()` options that built it. */
export type Preset = { readonly name: string; readonly config: OxlintConfig };

const OPTIONS_JSON_LIMIT = 80;

/** 0 off, 1 warn, 2 error. */
export function severityOf(value: unknown): number {
  const level: unknown = Array.isArray(value) ? value.at(0) : value;
  switch (level) {
    case "off":
    case "allow":
    case 0:
      return 0;
    case "warn":
    case 1:
      return 1;
    case "error":
    case "deny":
    case 2:
      return 2;
    default:
      throw new Error(`unknown oxlint severity: ${JSON.stringify(level)}`);
  }
}

function optionsOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value.slice(1) : [];
}

function renderOptions(options: readonly unknown[]): string {
  const json = JSON.stringify(options);
  if (json.length <= OPTIONS_JSON_LIMIT) return json;
  const hash = new Bun.CryptoHasher("sha256").update(json).digest("hex");
  return `sha256:${hash.slice(0, 12)}`;
}

/** The preset's value for a rule: top-level, else its first override. */
function presetValue(preset: OxlintConfig, rule: string): unknown {
  const topLevel = preset.rules?.[rule];
  if (topLevel !== undefined) return topLevel;
  return preset.overrides?.find(
    (override) => override.rules?.[rule] !== undefined,
  )?.rules?.[rule];
}

/** The entry one rule setting yields against the preset, if any. */
export function classifyRule(
  rule: string,
  value: unknown,
  base: unknown,
  scope: string,
): string | undefined {
  const baseSeverity = base === undefined ? 0 : severityOf(base);
  const severity = severityOf(value);
  if (baseSeverity === 0 || severity > baseSeverity) return undefined;
  if (severity === 0) return `off ${rule} @ ${scope}`;
  if (severity < baseSeverity) return `downgrade ${rule} @ ${scope}`;
  const options = optionsOf(value);
  if (JSON.stringify(options) === JSON.stringify(optionsOf(base))) {
    return undefined;
  }
  return `options ${rule} ${renderOptions(options)} @ ${scope}`;
}

/**
 * The preset variant whose overrides are the longest prefix of the config's
 * overrides. Throws when none is: the collector must learn the new shape.
 */
export function matchPreset(
  path: string,
  overrides: OxlintConfig["overrides"],
  presets: readonly Preset[],
): Preset {
  const ours = (overrides ?? []).map((override) => JSON.stringify(override));
  let best: Preset | undefined;
  for (const preset of presets) {
    const presetOverrides = preset.config.overrides ?? [];
    if (presetOverrides.length > ours.length) continue;
    const isPrefix = presetOverrides.every(
      (override, index) => JSON.stringify(override) === ours[index],
    );
    if (!isPrefix) continue;
    if (
      best === undefined ||
      presetOverrides.length > (best.config.overrides ?? []).length
    ) {
      best = preset;
    }
  }
  if (best === undefined) {
    throw new Error(
      `${path}: its overrides do not start with any recommended() variant's overrides; teach scripts/checks/config-suppressions the new preset shape`,
    );
  }
  return best;
}

function topLevelEntries(config: OxlintConfig, preset: OxlintConfig): string[] {
  const entries: string[] = [];
  const rules: Rules = config.rules ?? {};
  for (const [rule, value] of Object.entries(rules)) {
    const entry = classifyRule(rule, value, presetValue(preset, rule), "*");
    if (entry !== undefined) entries.push(entry);
  }
  for (const [rule, value] of Object.entries(preset.rules ?? {})) {
    if (rules[rule] === undefined && severityOf(value) > 0) {
      entries.push(`removed-by-option ${rule} @ *`);
    }
  }
  return entries;
}

/** Each (glob, rule, value) an override list sets. */
function overrideRules(
  overrides: OxlintConfig["overrides"],
): [glob: string, rule: string, value: unknown][] {
  return (overrides ?? []).flatMap((override) =>
    override.files.flatMap((glob) =>
      Object.entries(override.rules ?? {}).map(
        ([rule, value]): [string, string, unknown] => [glob, rule, value],
      ),
    ),
  );
}

function overrideEntries(
  overrides: OxlintConfig["overrides"],
  preset: OxlintConfig,
): string[] {
  return overrideRules(overrides).flatMap(([glob, rule, value]) => {
    const entry = classifyRule(rule, value, presetValue(preset, rule), glob);
    return entry === undefined ? [] : [entry];
  });
}

/** Each glob an override excludes from the files it covers. */
function excludeFilesEntries(overrides: OxlintConfig["overrides"]): string[] {
  return (overrides ?? []).flatMap((override) =>
    (override.excludeFiles ?? []).map(
      (glob) => `exclude-files ${glob} @ ${override.files.join(",")}`,
    ),
  );
}

function settingEntries(config: OxlintConfig, preset: OxlintConfig): string[] {
  const entries: string[] = [];
  for (const field of ["options", "categories"] as const) {
    const ours = config[field] ?? {};
    for (const [key, value] of Object.entries(preset[field] ?? {})) {
      if (JSON.stringify(ours[key]) !== JSON.stringify(value)) {
        entries.push(
          `setting ${field}.${key} ${JSON.stringify(ours[key] ?? null)}`,
        );
      }
    }
  }
  const plugins = new Set(config.plugins);
  for (const plugin of preset.plugins ?? []) {
    if (!plugins.has(plugin)) entries.push(`setting plugins -${plugin}`);
  }
  const jsPlugins = new Set(
    (config.jsPlugins ?? []).map((entry) => JSON.stringify(entry)),
  );
  for (const entry of preset.jsPlugins ?? []) {
    if (!jsPlugins.has(JSON.stringify(entry))) {
      entries.push(`setting jsPlugins -${JSON.stringify(entry)}`);
    }
  }
  return entries;
}

function sortUnique(entries: readonly string[]): string[] {
  return [...new Set(entries)].sort(byCodePoint);
}

/** Every relaxation of the preset in one imported config. */
export function configEntries(
  path: string,
  raw: unknown,
  presets: readonly Preset[],
  defaultIgnores: readonly string[],
): string[] {
  const config = OxlintConfigSchema.parse(raw);
  const preset = matchPreset(path, config.overrides, presets).config;
  const ownOverrides = config.overrides?.slice(preset.overrides?.length ?? 0);
  const defaults = new Set(defaultIgnores);
  return sortUnique([
    ...topLevelEntries(config, preset),
    ...overrideEntries(ownOverrides, preset),
    ...excludeFilesEntries(ownOverrides),
    ...(config.ignorePatterns ?? [])
      .filter((pattern) => !defaults.has(pattern))
      .map((pattern) => `ignore ${pattern}`),
    ...settingEntries(config, preset),
  ]);
}

/**
 * The preset's own relaxations: rules it sets to warn, rules its override
 * blocks switch off, and its default ignore patterns.
 */
export function presetEntries(
  preset: OxlintConfig,
  defaultIgnores: readonly string[],
): string[] {
  const entries: string[] = [];
  for (const [rule, value] of Object.entries(preset.rules ?? {})) {
    if (severityOf(value) === 1) entries.push(`warn ${rule}`);
  }
  for (const [glob, rule, value] of overrideRules(preset.overrides)) {
    if (severityOf(value) === 0) entries.push(`off ${rule} @ ${glob}`);
  }
  entries.push(...excludeFilesEntries(preset.overrides));
  entries.push(...defaultIgnores.map((pattern) => `ignore ${pattern}`));
  return sortUnique(entries);
}
