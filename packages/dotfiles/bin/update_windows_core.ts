import os from "node:os";
import path from "node:path";
import { z } from "zod";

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

const PackagesManifestSchema = z.object({
  packages: z.object({
    winget: z.array(z.string()).default([]),
    upgrade_exclude: z.array(z.string()).default([]),
    winget_games: z.array(z.string()).default([]),
  }),
});

export const WingetExportSchema = z.object({
  Sources: z
    .array(
      z.object({
        SourceDetails: z
          .object({
            Name: z.string().optional(),
          })
          .optional(),
        Packages: z
          .array(
            z.object({
              PackageIdentifier: z.string(),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

export function parseCliArgs(argv: readonly string[]): UpdateOptions {
  let dryRun = false;
  let all = false;
  let includeMachine = false;
  let wsl = false;
  let skipChezmoi = false;
  let skipWinget = false;
  let skipToolkit = false;
  let sourceDir: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }
    switch (arg) {
      case "--dry-run": {
        dryRun = true;
        break;
      }
      case "--all": {
        all = true;
        break;
      }
      case "--include-machine": {
        includeMachine = true;
        break;
      }
      case "--wsl": {
        wsl = true;
        break;
      }
      case "--skip-chezmoi": {
        skipChezmoi = true;
        break;
      }
      case "--skip-winget": {
        skipWinget = true;
        break;
      }
      case "--skip-toolkit": {
        skipToolkit = true;
        break;
      }
      case "--source": {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new Error("--source requires a directory path");
        }
        sourceDir = next;
        index += 1;
        break;
      }
      case "--help":
      case "-h": {
        throw new Error(
          "Usage: update [--dry-run] [--all] [--include-machine] [--wsl] [--skip-chezmoi] [--skip-winget] [--skip-toolkit] [--source <dir>]",
        );
      }
      default: {
        throw new Error(`Unknown argument: ${arg}`);
      }
    }
  }

  return {
    dryRun,
    all,
    includeMachine,
    wsl,
    skipChezmoi,
    skipWinget,
    skipToolkit,
    ...(sourceDir === undefined ? {} : { sourceDir }),
  };
}

export function parsePackagesManifest(yamlText: string): PackagesManifest {
  const parsed = PackagesManifestSchema.parse(Bun.YAML.parse(yamlText));
  return {
    winget: parsed.packages.winget,
    upgradeExclude: parsed.packages.upgrade_exclude,
    wingetGames: parsed.packages.winget_games,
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
  if (hasSourceColumn && tokens.at(-1) !== "winget") {
    return undefined;
  }
  // Skip Source (when present), Available, and Version from the right, then
  // scan right-to-left for the Winget Id (handles spaces in Name and `< ver`).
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
    if (!inTable) {
      continue;
    }
    const id = extractWingetIdFromRow(line, hasSourceColumn);
    if (id !== undefined) {
      found.add(id);
    }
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

  const canonicalByLower = new Map<string, string>();
  for (const id of manifest.winget) {
    canonicalByLower.set(id.toLowerCase(), id);
  }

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
  const known = new Set<string>();
  for (const id of [...manifest.winget, ...manifest.wingetGames]) {
    known.add(id.toLowerCase());
  }

  const untracked = new Set<string>();
  for (const id of exportedIds) {
    if (known.has(id.toLowerCase()) || isWindowsRuntimeWingetId(id)) {
      continue;
    }
    untracked.add(id);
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
    const text = decoder.decode(chunk);
    await writable.write(new TextEncoder().encode(`${prefix} ${text}`));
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
    isElevated: async () => {
      const check = await capture({ executable: "net.exe", args: ["session"] });
      return check.exitCode === 0;
    },
    fileExists: (filePath) => Bun.file(filePath).exists(),
    readTextFile: (filePath) => Bun.file(filePath).text(),
    deleteFile: async (filePath) => {
      const file = Bun.file(filePath);
      if (await file.exists()) {
        await file.delete();
      }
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
