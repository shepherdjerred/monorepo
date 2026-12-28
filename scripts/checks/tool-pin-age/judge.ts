/**
 * The 30-day rule for tool pins, judged from recorded dates alone. It applies
 * to update sweeps; a targeted update of one named tool may be any age.
 *
 * `config/tool-pin-ages.json` holds one record per pinned tool across
 * `.mise.toml`, `mise.lock` (rebuilt artifacts with dated release tags),
 * root `package.json` `devDependencies`, the two dotfiles mise configs,
 * `dotnet-tools.json`, the Storm Gradle Java linters, the Storm Forum PHP
 * runtime image, and unmanaged entries in `packages/version-catalog/src/catalog.json`.
 * Managed version-catalog entries are gated by Renovate's fail-closed 30-day
 * `minimumReleaseAge` + `timestamp-required` contract, verified offline here so
 * Renovate PRs need no manual step.
 *
 * Age is measured between release and adoption dates, not against today, so a
 * verdict needs no network and a pass never expires.
 */

import { z } from "zod";

export const PINS_FILE = ".mise.toml";
export const RECORDS_FILE = "config/tool-pin-ages.json";
export const UPDATE_COMMAND = "bun run check-tool-pin-age --update";

const MINIMUM_AGE_DAYS = 30;
const DAY_MS = 86_400_000;
const FLOATING_MISE_REFS = new Set(["latest", "lts", "nightly"]);
const REBUILT_TAG_RE = /\/releases\/download\/(\d{8})\//u;
const SHA256_DIGEST_RE = /@sha256:[a-f0-9]{64}$/u;
const STORM_FORUM_PHP_RE = /^FROM\s+php:(\S+)\s+AS\s+runtime\b/mu;

const GRADLE_LINTER_VERSION_KEYS = [
  "errorprone",
  "nullaway",
  "errorprone-support",
  "google-java-format",
  "ktfmt",
  "pmd",
] as const;
const GRADLE_LINTER_PLUGIN_KEYS = ["errorprone", "spotless"] as const;

const TimestampSchema = z.iso.datetime();

const ExceptionSchema = z.discriminatedUnion("kind", [
  // Young when this check was added. The set can only shrink.
  z.strictObject({
    kind: z.literal("starting-list"),
    oldEnoughOn: z.iso.date(),
  }),
  // Someone chose to update this one tool, so its age does not matter.
  z.strictObject({ kind: z.literal("targeted") }),
]);

const PinRecordSchema = z.strictObject({
  version: z.string().min(1),
  released: TimestampSchema,
  adopted: TimestampSchema,
  /** Where `released` comes from: a release page or the lookup command. */
  source: z.string().min(1),
  exception: ExceptionSchema.optional(),
});
export type PinRecord = z.infer<typeof PinRecordSchema>;

const RecordsFileSchema = z.strictObject({
  tools: z.record(z.string(), PinRecordSchema),
});

const PinsSchema = z.object({
  tools: z.record(
    z.string(),
    z.union([
      z.string(),
      z
        .looseObject({ version: z.string() })
        .transform(({ version }) => version),
    ]),
  ),
});

export type Pins = Readonly<Record<string, string>>;
export type Records = Readonly<Record<string, PinRecord>>;

/** Each tool in a parsed `.mise.toml` with its requested version. */
export function parsePins(miseToml: unknown): Pins {
  return PinsSchema.parse(miseToml).tools;
}

export function parseRecords(text: string): Records {
  return RecordsFileSchema.parse(JSON.parse(text)).tools;
}

/** When a release has been public for 30 full days. */
export function oldEnoughAt(released: string): Date {
  return new Date(Date.parse(released) + MINIMUM_AGE_DAYS * DAY_MS);
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function adoptedYoung(record: PinRecord): boolean {
  return new Date(record.adopted) < oldEnoughAt(record.released);
}

function recordProblems(record: PinRecord, now: Date): string[] {
  const { adopted, exception, released } = record;
  const oldEnoughOn = isoDate(oldEnoughAt(released));
  // Both dates being in the past is the one use of the clock. It can turn a
  // failure into a pass as time moves on, never the reverse.
  if (new Date(adopted) > now) return ["its adoption date is in the future"];
  if (!adoptedYoung(record)) {
    return exception === undefined
      ? []
      : [
          `it was old enough when adopted; remove its exception (\`${UPDATE_COMMAND}\`)`,
        ];
  }
  if (exception === undefined) {
    return [
      `released ${released} and adopted ${adopted}, under ${String(MINIMUM_AGE_DAYS)} days later. Wait until ${oldEnoughAt(released).toISOString()}, then run \`${UPDATE_COMMAND}\`. If this tool was updated on purpose, not in a sweep, run \`${UPDATE_COMMAND} --targeted <tool>\` now`,
    ];
  }
  return exception.kind === "starting-list" &&
    exception.oldEnoughOn !== oldEnoughOn
    ? [`its oldEnoughOn must be ${oldEnoughOn}, 30 days after its release`]
    : [];
}

/** Pins with no usable record, too young, or with a record nothing pins. */
export function ageViolations(
  pins: Pins,
  records: Records,
  now: Date,
): string[] {
  const violations = Object.entries(pins).flatMap(([tool, version]) => {
    const record = records[tool];
    const problems =
      record?.version === version
        ? recordProblems(record, now)
        : [
            `release date unknown, which never counts as old enough; record it with \`${UPDATE_COMMAND}\``,
          ];
    return problems.map((problem) => `${tool}@${version}: ${problem}`);
  });
  const stale = Object.keys(records)
    .filter((tool) => !(tool in pins))
    .map(
      (tool) =>
        `${tool}: recorded but no longer pinned; remove it (\`${UPDATE_COMMAND}\`)`,
    );
  return [...violations, ...stale];
}

function startingList(records: Records): Set<string> {
  return new Set(
    Object.entries(records)
      .filter(([, { exception }]) => exception?.kind === "starting-list")
      .map(([tool, { version }]) => `${tool}@${version}`),
  );
}

/**
 * Starting-list entries the change base did not have. `base` is undefined only
 * for the change that adds the records file, whose list is the starting one.
 */
export function startingListGrowth(
  records: Records,
  base: Records | undefined,
): string[] {
  if (base === undefined) return [];
  const atBase = startingList(base);
  return [...startingList(records)]
    .filter((pin) => !atBase.has(pin))
    .map(
      (pin) =>
        `${pin}: new on the starting list, which can only shrink; wait until the release is old enough`,
    );
}

const PackageJsonSchema = z.object({
  devDependencies: z.record(z.string(), z.string()),
});
const DotnetToolsSchema = z.object({
  tools: z.record(z.string(), z.object({ version: z.string().min(1) })),
});
const GradleCatalogSchema = z.object({
  versions: z.record(z.string(), z.string()),
  plugins: z.record(
    z.string(),
    z.object({
      id: z.string(),
      version: z.union([z.string(), z.object({ ref: z.string() })]).optional(),
    }),
  ),
});
const MiseLockPlatformSchema = z.looseObject({ url: z.string().optional() });
const MiseLockEntrySchema = z.looseObject({ version: z.string().min(1) });
const MiseLockSchema = z.object({
  tools: z.record(
    z.string(),
    z.union([MiseLockEntrySchema, z.array(MiseLockEntrySchema)]),
  ),
});
const VersionCatalogSchema = z.object({
  entries: z.array(
    z.object({
      name: z.string().min(1),
      artifactType: z.string(),
      management: z.looseObject({ managed: z.boolean() }),
      value: z.string().min(1),
    }),
  ),
});
const RenovateManagerSchema = z.looseObject({
  managerFilePatterns: z.array(z.string()).optional(),
  matchStrings: z.array(z.string()).optional(),
});
const RenovateRuleSchema = z.looseObject({
  description: z.string().optional(),
  minimumReleaseAge: z.unknown().optional(),
  minimumReleaseAgeBehaviour: z.unknown().optional(),
});
const RenovateConfigSchema = z.looseObject({
  minimumReleaseAge: z.string().optional(),
  minimumReleaseAgeBehaviour: z.string().optional(),
  customManagers: z.array(RenovateManagerSchema).default([]),
  packageRules: z.array(RenovateRuleSchema).default([]),
});

function parsePinnedMiseTools(miseToml: unknown, prefix: string): Pins {
  return Object.fromEntries(
    Object.entries(parsePins(miseToml))
      .filter(([, version]) => !FLOATING_MISE_REFS.has(version))
      .map(([tool, version]) => [`${prefix}:${tool}`, version]),
  );
}

function newestBuildTag(entry: Record<string, unknown>): string | undefined {
  const tags = Object.entries(entry).flatMap(([key, value]) => {
    if (!key.startsWith("platforms.")) return [];
    const parsed = MiseLockPlatformSchema.safeParse(value);
    const tag = parsed.success
      ? REBUILT_TAG_RE.exec(parsed.data.url ?? "")?.[1]
      : undefined;
    return tag === undefined ? [] : [tag];
  });
  return tags.toSorted().at(-1);
}

function parseMiseLockRebuilds(miseLock: unknown): Pins {
  const result: Record<string, string> = {};
  for (const [tool, raw] of Object.entries(
    MiseLockSchema.parse(miseLock).tools,
  )) {
    const entries = Array.isArray(raw) ? raw : [raw];
    for (const entry of entries) {
      const tag = newestBuildTag(entry);
      if (tag !== undefined)
        result[`mise-lock:${tool}`] = `${entry.version}+${tag}`;
    }
  }
  return result;
}

function resolveGradleVersion(
  versions: Readonly<Record<string, string>>,
  raw: string | { ref: string } | undefined,
): string | undefined {
  if (typeof raw === "string") return raw;
  return raw === undefined ? undefined : versions[raw.ref];
}

function parseGradleLinterPins(gradleCatalog: unknown): Pins {
  const result: Record<string, string> = {};
  const gradle = GradleCatalogSchema.parse(gradleCatalog);
  for (const key of GRADLE_LINTER_VERSION_KEYS) {
    const version = gradle.versions[key];
    if (version === undefined)
      throw new Error(`missing Gradle linter "${key}"`);
    result[`gradle-linter:${key}`] = version;
  }
  for (const key of GRADLE_LINTER_PLUGIN_KEYS) {
    const version = resolveGradleVersion(
      gradle.versions,
      gradle.plugins[key]?.version,
    );
    if (version === undefined)
      throw new Error(`missing Gradle plugin "${key}"`);
    result[`gradle-linter:plugin-${key}`] = version;
  }
  return result;
}

/**
 * Extracts pins outside root `.mise.toml` judged from `config/tool-pin-ages.json`:
 * root `package.json` `devDependencies`, dotfiles mise configs, `dotnet-tools.json`,
 * Storm Gradle Java linters, Storm Forum PHP image, dated `mise.lock` rebuilds,
 * and unmanaged `packages/version-catalog/src/catalog.json` entries.
 */
export function parseExtraPins(sources: {
  packageJson: string;
  dotfilesMise: unknown;
  dotfilesWindowsMise: unknown;
  dotnetToolsJson: string;
  gradleCatalog: unknown;
  stormForumDockerfile: string;
  miseLock: unknown;
  versionCatalogJson: string;
}): Pins {
  const result: Record<string, string> = {
    ...parsePinnedMiseTools(sources.dotfilesMise, "dotfiles-mise"),
    ...parsePinnedMiseTools(
      sources.dotfilesWindowsMise,
      "dotfiles-windows-mise",
    ),
    ...parseMiseLockRebuilds(sources.miseLock),
    ...parseGradleLinterPins(sources.gradleCatalog),
  };

  for (const [name, spec] of Object.entries(
    PackageJsonSchema.parse(JSON.parse(sources.packageJson)).devDependencies,
  )) {
    result[`npm:${name}`] = spec.replace(/^[\^~]/u, "");
  }
  for (const [name, { version }] of Object.entries(
    DotnetToolsSchema.parse(JSON.parse(sources.dotnetToolsJson)).tools,
  )) {
    result[`dotnet-tool:${name}`] = version;
  }
  const phpMatch = STORM_FORUM_PHP_RE.exec(sources.stormForumDockerfile);
  if (phpMatch?.[1] === undefined) {
    throw new Error(
      "missing `FROM php:<tag>@<digest> AS runtime` in storm-forum/Dockerfile",
    );
  }
  result["docker:storm-forum/php"] = phpMatch[1];
  for (const entry of VersionCatalogSchema.parse(
    JSON.parse(sources.versionCatalogJson),
  ).entries) {
    if (!entry.management.managed)
      result[`catalog:${entry.name}`] = entry.value;
  }
  return result;
}

function addCatalogMatches(
  matched: Set<string>,
  catalogJson: string,
  pattern: string,
): void {
  for (const match of catalogJson.matchAll(new RegExp(pattern, "gu"))) {
    const depName = match.groups?.["depName"];
    if (depName !== undefined) matched.add(depName);
  }
}

function renovateCatalogMatchedNames(
  catalogJson: string,
  customManagers: z.infer<typeof RenovateConfigSchema>["customManagers"],
): Set<string> {
  const matched = new Set<string>();
  for (const manager of customManagers) {
    const targetsCatalog =
      manager.managerFilePatterns?.includes(
        "packages/version-catalog/src/catalog.json",
      ) ?? false;
    if (!targetsCatalog) continue;
    for (const pattern of manager.matchStrings ?? []) {
      addCatalogMatches(matched, catalogJson, pattern);
    }
  }
  return matched;
}

function renovateAgePolicyViolations(
  renovate: z.infer<typeof RenovateConfigSchema>,
): string[] {
  const violations: string[] = [];
  if (renovate.minimumReleaseAge !== "30 days") {
    violations.push(
      `renovate.json: minimumReleaseAge must be "30 days" (got ${JSON.stringify(renovate.minimumReleaseAge)})`,
    );
  }
  if (renovate.minimumReleaseAgeBehaviour !== "timestamp-required") {
    violations.push(
      `renovate.json: minimumReleaseAgeBehaviour must be "timestamp-required" (got ${JSON.stringify(renovate.minimumReleaseAgeBehaviour)})`,
    );
  }
  for (const rule of renovate.packageRules) {
    if (
      rule.minimumReleaseAge !== undefined ||
      rule.minimumReleaseAgeBehaviour !== undefined
    ) {
      const label = rule.description ?? "unnamed packageRule";
      violations.push(
        `renovate.json: packageRule (${label}) must not override minimumReleaseAge or minimumReleaseAgeBehaviour`,
      );
    }
  }
  return violations;
}

/**
 * Offline 30-day policy check for managed entries in
 * `packages/version-catalog/src/catalog.json`. Renovate PRs for managed catalog
 * entries need no manual step, so rather than requiring a hand-recorded date on
 * every Renovate PR, we enforce that Renovate's fail-closed 30-day rule covers
 * every managed catalog entry and every image entry is digest-pinned.
 */
export function catalogRenovateViolations(
  catalogJson: string,
  renovateJson: string,
): string[] {
  const catalog = VersionCatalogSchema.parse(JSON.parse(catalogJson));
  const renovate = RenovateConfigSchema.parse(JSON.parse(renovateJson));
  const violations = renovateAgePolicyViolations(renovate);
  const matchedNames = renovateCatalogMatchedNames(
    catalogJson,
    renovate.customManagers,
  );

  for (const entry of catalog.entries) {
    if (entry.artifactType === "image" && !SHA256_DIGEST_RE.test(entry.value)) {
      violations.push(
        `catalog:${entry.name}: image entry must be pinned with an @sha256 digest`,
      );
    }
    if (entry.management.managed && !matchedNames.has(entry.name)) {
      violations.push(
        `catalog:${entry.name}: managed catalog entry is not matched by renovate.json's catalog customManager, so Renovate's 30-day rule cannot gate it`,
      );
    }
  }

  return violations;
}
