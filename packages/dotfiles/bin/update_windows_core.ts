import os from "node:os";
import path from "node:path";
import {
  listHostMsys2Processes,
  type Msys2Process,
} from "./update_windows_msys2.ts";

export type Command = {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly allowedExitCodes?: readonly number[];
};

export type CommandOutput = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

export type RunCommand = (command: Command) => Promise<void>;
export type CaptureCommand = (command: Command) => Promise<CommandOutput>;

export type UpdateDeps = {
  readonly runCommand: RunCommand;
  readonly captureCommand: CaptureCommand;
  readonly listMsys2Processes: () => Promise<readonly Msys2Process[]>;
  readonly isElevated: () => Promise<boolean>;
  readonly fileExists: (filePath: string) => Promise<boolean>;
  readonly readTextFile: (filePath: string) => Promise<string>;
  readonly deleteFile: (filePath: string) => Promise<void>;
  readonly tempDir: () => string;
  readonly homeDir: () => string;
  readonly localAppDataDir: () => string;
  readonly log: (message: string) => void;
};

export type UpdateOptions = {
  readonly dryRun: boolean;
  readonly all: boolean;
  readonly includeMachine: boolean;
  readonly allowMsys2Restart: boolean;
  readonly wsl: boolean;
  readonly skipChezmoi: boolean;
  readonly skipWinget: boolean;
  readonly skipToolkit: boolean;
  readonly sourceDir?: string;
};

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

// Winget exits with 0x8A15002B when a targeted package has no applicable update.
export const WINGET_NO_APPLICABLE_UPDATE = -1_978_335_189;

export const SHIMMED_WINGET_PACKAGES: readonly string[] = [
  "twpayne.chezmoi",
  "Anthropic.ClaudeCode",
  "OpenAI.Codex",
  "Oven-sh.Bun",
  "Google.AntigravityCLI",
  "Sidero.talosctl",
];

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

const CLI_BOOLEAN_FLAGS = new Set([
  "--dry-run",
  "--all",
  "--include-machine",
  "--allow-msys2-restart",
  "--wsl",
  "--skip-chezmoi",
  "--skip-winget",
  "--skip-toolkit",
]);

export function parseCliArgs(argv: readonly string[]): UpdateOptions {
  const flags = new Set<string>();
  let sourceDir: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (CLI_BOOLEAN_FLAGS.has(arg)) {
      flags.add(arg);
    } else if (arg === "--source") {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error("--source requires a directory path");
      }
      sourceDir = next;
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      throw new Error(
        "Usage: update [--dry-run] [--all] [--include-machine] [--allow-msys2-restart] [--wsl] [--skip-chezmoi] [--skip-winget] [--skip-toolkit] [--source <dir>]",
      );
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    dryRun: flags.has("--dry-run"),
    all: flags.has("--all"),
    includeMachine: flags.has("--include-machine"),
    allowMsys2Restart: flags.has("--allow-msys2-restart"),
    wsl: flags.has("--wsl"),
    skipChezmoi: flags.has("--skip-chezmoi"),
    skipWinget: flags.has("--skip-winget"),
    skipToolkit: flags.has("--skip-toolkit"),
    ...(sourceDir === undefined ? {} : { sourceDir }),
  };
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

function isLikelyWingetId(token: string): boolean {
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
    if (!managed.has(lower) || excluded.has(lower) || seen.has(lower)) continue;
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

async function pipeThrough(
  prefix: string,
  readable: ReadableStream<Uint8Array>,
  writable: typeof Bun.stdout,
): Promise<void> {
  const decoder = new TextDecoder();
  for await (const chunk of readable) {
    await writable.write(
      new TextEncoder().encode(`${prefix} ${decoder.decode(chunk)}`),
    );
  }
}

export async function run({
  executable,
  args,
  cwd,
  allowedExitCodes = [0],
}: Command): Promise<void> {
  const prefix = `[${executable} ${args.join(" ")}]`;
  const proc = Bun.spawn([executable, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    ...(cwd === undefined ? {} : { cwd }),
    windowsHide: true,
  });
  await Promise.all([
    pipeThrough(prefix, proc.stdout, Bun.stdout),
    pipeThrough(prefix, proc.stderr, Bun.stderr),
  ]);
  const exitCode = await proc.exited;
  if (!allowedExitCodes.includes(exitCode)) {
    throw new Error(`${prefix} exited with code ${exitCode.toString()}`);
  }
}

export async function capture({
  executable,
  args,
}: Command): Promise<CommandOutput> {
  const proc = Bun.spawn([executable, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

export function defaultDeps(): UpdateDeps {
  return {
    runCommand: run,
    captureCommand: capture,
    listMsys2Processes: () => listHostMsys2Processes(capture, process.pid),
    isElevated: async () => {
      const check = await capture({ executable: "net.exe", args: ["session"] });
      return check.exitCode === 0;
    },
    fileExists: (filePath) => Bun.file(filePath).exists(),
    readTextFile: (filePath) => Bun.file(filePath).text(),
    deleteFile: async (filePath) => {
      const file = Bun.file(filePath);
      if (await file.exists()) await file.delete();
    },
    tempDir: () => os.tmpdir(),
    homeDir: () => Bun.env["USERPROFILE"] ?? os.homedir(),
    localAppDataDir: () =>
      Bun.env["LOCALAPPDATA"] ??
      path.win32.join(
        Bun.env["USERPROFILE"] ?? os.homedir(),
        "AppData",
        "Local",
      ),
    log: (message) => {
      console.log(message);
    },
  };
}
