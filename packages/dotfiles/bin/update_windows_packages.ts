export type PackagesManifest = {
  readonly winget: readonly string[];
  readonly upgradeExclude: readonly string[];
  readonly wingetGames: readonly string[];
};

export type WingetExport = {
  readonly Sources: readonly {
    readonly SourceDetails?: { readonly Name?: string };
    readonly Packages: readonly { readonly PackageIdentifier: string }[];
  }[];
};

const WINGET_ID_REGEX = /^[a-z0-9][\w+&-]*\.[a-z0-9][\w.+&-]*$/i;
const DOTTED_VERSION_REGEX = /^\d+(?:\.\d+)+$/;
const RUNTIME_WINGET_PREFIXES: readonly RegExp[] = [
  /^Microsoft\.VCRedist\./i,
  /^Microsoft\.VCLibs\./i,
  /^Microsoft\.WindowsAppRuntime\./i,
  /^Microsoft\.UI\.Xaml\./i,
  /^Microsoft\.DotNet\./i,
  /^Microsoft\.AppInstaller$/i,
  /^Microsoft\.DirectX$/i,
  /^Microsoft\.Edge($|WebView)/i,
  /^Microsoft\.GameInput$/i,
  /^Microsoft\.CLRTypes/i,
  /^Nvidia\.PhysX/i,
  /^CreativeTechnology\.OpenAL$/i,
];

function asObjectMap(value: unknown, label: string): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected object for ${label}`);
  }
  return new Map(Object.entries(value));
}

function asStringArray(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new TypeError(`Expected array for ${label}`);
  }
  return value.map((entry, index) => {
    if (typeof entry !== "string") {
      throw new TypeError(`Expected string at ${label}[${index.toString()}]`);
    }
    return entry;
  });
}

export function parsePackagesManifest(yamlText: string): PackagesManifest {
  const root = asObjectMap(Bun.YAML.parse(yamlText), "manifest");
  const packages = asObjectMap(root.get("packages"), "manifest.packages");
  return {
    winget: asStringArray(packages.get("winget"), "manifest.packages.winget"),
    upgradeExclude: asStringArray(
      packages.get("upgrade_exclude"),
      "manifest.packages.upgrade_exclude",
    ),
    wingetGames: asStringArray(
      packages.get("winget_games"),
      "manifest.packages.winget_games",
    ),
  };
}

function parseWingetSource(rawSource: unknown, sourceIndex: number) {
  const prefix = `winget export Sources[${sourceIndex.toString()}]`;
  const source = asObjectMap(rawSource, prefix);
  const rawDetails = source.get("SourceDetails");
  let sourceDetails: { readonly Name?: string } | undefined;
  if (rawDetails !== undefined) {
    const details = asObjectMap(rawDetails, `${prefix}.SourceDetails`);
    const rawName = details.get("Name");
    if (rawName !== undefined && typeof rawName !== "string") {
      throw new TypeError(`Expected string for ${prefix}.SourceDetails.Name`);
    }
    sourceDetails = rawName === undefined ? {} : { Name: rawName };
  }
  const rawPackages = source.get("Packages");
  if (rawPackages !== undefined && !Array.isArray(rawPackages)) {
    throw new TypeError(`Expected array for ${prefix}.Packages`);
  }
  const packages = (rawPackages ?? []).map((rawPkg, pkgIndex) => {
    const pkg = asObjectMap(
      rawPkg,
      `${prefix}.Packages[${pkgIndex.toString()}]`,
    );
    const id = pkg.get("PackageIdentifier");
    if (typeof id !== "string") {
      throw new TypeError(
        `Expected string for ${prefix}.Packages[${pkgIndex.toString()}].PackageIdentifier`,
      );
    }
    return { PackageIdentifier: id };
  });
  return {
    ...(sourceDetails === undefined ? {} : { SourceDetails: sourceDetails }),
    Packages: packages,
  };
}

export function parseWingetExport(value: unknown): WingetExport {
  const root = asObjectMap(value, "winget export");
  const rawSources = root.get("Sources");
  if (rawSources === undefined) return { Sources: [] };
  if (!Array.isArray(rawSources)) {
    throw new TypeError("Expected array for winget export Sources");
  }
  return {
    Sources: rawSources.map((rawSource, index) =>
      parseWingetSource(rawSource, index),
    ),
  };
}

export function isWindowsRuntimeWingetId(id: string): boolean {
  return RUNTIME_WINGET_PREFIXES.some((pattern) => pattern.test(id));
}

export function isLikelyWingetId(token: string): boolean {
  return WINGET_ID_REGEX.test(token) && !DOTTED_VERSION_REGEX.test(token);
}

function extractWingetIdFromRow(
  line: string,
  hasSourceColumn: boolean,
): string | undefined {
  const tokens = line.split(/\s+/);
  if (hasSourceColumn && tokens.at(-1) !== "winget") return undefined;
  const startIndex = hasSourceColumn ? tokens.length - 4 : tokens.length - 3;
  for (let i = startIndex; i >= 0; i -= 1) {
    const candidate = tokens[i];
    if (candidate !== undefined && isLikelyWingetId(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function parseWingetUpgradeOutput(output: string): string[] {
  const found = new Set<string>();
  let inTable = false;
  let hasSourceColumn = false;
  let lastNonEmptyLine = "";

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || /^\d+\s+upgrades?\s+available/i.test(line)) {
      inTable = false;
      continue;
    }
    if (/^-{5,}$/.test(line)) {
      inTable = true;
      hasSourceColumn = /\bSource$/i.test(lastNonEmptyLine);
      continue;
    }
    lastNonEmptyLine = line;
    if (!inTable) continue;
    const id = extractWingetIdFromRow(line, hasSourceColumn);
    if (id !== undefined) found.add(id);
  }
  return [...found];
}

export function selectWingetUpgrades(
  availableIds: readonly string[],
  manifest: PackagesManifest,
  includeExcluded: boolean,
): string[] {
  const managed = new Set(manifest.winget.map((id) => id.toLowerCase()));
  const excluded = includeExcluded
    ? new Set<string>()
    : new Set(manifest.upgradeExclude.map((id) => id.toLowerCase()));
  const canonicalByLower = new Map(
    manifest.winget.map((id) => [id.toLowerCase(), id] as const),
  );
  const selected: string[] = [];
  const seen = new Set<string>();
  for (const id of availableIds) {
    const lower = id.toLowerCase();
    if (!managed.has(lower) || excluded.has(lower) || seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    selected.push(canonicalByLower.get(lower) ?? id);
  }
  return selected;
}

export function findUntrackedWingetPackages(
  exportedIds: readonly string[],
  manifest: PackagesManifest,
): string[] {
  const known = new Set(
    [...manifest.winget, ...manifest.wingetGames].map((id) => id.toLowerCase()),
  );
  const untracked = new Set<string>();
  for (const id of exportedIds) {
    if (!known.has(id.toLowerCase()) && !isWindowsRuntimeWingetId(id)) {
      untracked.add(id);
    }
  }
  return [...untracked].toSorted((a, b) => a.localeCompare(b));
}
