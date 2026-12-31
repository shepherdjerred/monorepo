import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  runElevatedWinget,
  type RunElevatedWinget,
} from "./update-windows-elevation.ts";
import {
  listHostMsys2Processes,
  type Msys2Process,
} from "./update_windows_msys2.ts";

import { run, type Command, type RunCommand } from "./update-command.ts";

export type CommandOutput = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

export type CaptureCommand = (command: Command) => Promise<CommandOutput>;

export type UpdateDeps = {
  readonly runCommand: RunCommand;
  readonly captureCommand: CaptureCommand;
  readonly listMsys2Processes: () => Promise<readonly Msys2Process[]>;
  readonly isElevated: () => Promise<boolean>;
  // Present on the real updater. Runs the command with the interactive
  // desktop token so user-scope winget is not rejected on an Admin shell.
  readonly runUnelevated?: RunCommand;
  readonly captureUnelevated?: CaptureCommand;
  readonly runElevatedWinget?: RunElevatedWinget;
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

// Winget exits with 0x8A15002B when a targeted package has no applicable update.
export const WINGET_NO_APPLICABLE_UPDATE = -1_978_335_189;

// 0x8A15007D: an Administrator token cannot install or upgrade a user-scope
// package. Windows process status keeps only the low 8 bits (125).
export const WINGET_ADMIN_CONTEXT_PROHIBITED = -1_978_335_107;
const WINGET_ADMIN_CONTEXT_PROHIBITED_EXIT = 125;

export function isWingetAdminContextProhibited(exitCode: number): boolean {
  return (
    exitCode === WINGET_ADMIN_CONTEXT_PROHIBITED ||
    exitCode === WINGET_ADMIN_CONTEXT_PROHIBITED_EXIT
  );
}

export const SHIMMED_WINGET_PACKAGES: readonly string[] = [
  "twpayne.chezmoi",
  "Anthropic.ClaudeCode",
  "OpenAI.Codex",
  "Oven-sh.Bun",
  "Google.AntigravityCLI",
  "Sidero.talosctl",
];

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

const UPDATE_LOG_KEEP = 30;

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

function updateLogStamp(date: Date): string {
  return [
    date.getFullYear().toString(),
    pad2(date.getMonth() + 1),
    pad2(date.getDate()),
    "-",
    pad2(date.getHours()),
    pad2(date.getMinutes()),
    pad2(date.getSeconds()),
  ].join("");
}

export function updateLogDir(homeDir: string): string {
  return path.join(homeDir, ".local", "state", "dotfiles-update");
}

async function pruneUpdateLogs(dir: string, keep: number): Promise<void> {
  const entries = await readdir(dir);
  const names = entries
    .filter((name) => /^update-.*\.log$/u.test(name))
    .toSorted((a, b) => a.localeCompare(b));
  const extra = names.length - keep;
  if (extra <= 0) {
    return;
  }
  await Promise.all(
    names.slice(0, extra).map((name) => unlink(path.join(dir, name))),
  );
}

export type UpdateTranscript = {
  readonly path: string;
  readonly write: (text: string) => Promise<void>;
  readonly close: () => Promise<void>;
};

/** One transcript per run. Older files beyond the newest 30 are removed. */
export async function openUpdateTranscript(
  homeDir: string,
  label?: "winget",
): Promise<UpdateTranscript> {
  const dir = updateLogDir(homeDir);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(
    dir,
    `update-${updateLogStamp(new Date())}-${process.pid.toString()}${label === undefined ? "" : `-${label}`}.log`,
  );
  await appendFile(filePath, "");
  await pruneUpdateLogs(dir, UPDATE_LOG_KEEP);
  let pending = Promise.resolve();
  return {
    path: filePath,
    write: async (text: string): Promise<void> => {
      const previous = pending;
      let release: (() => void) | undefined;
      pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        await appendFile(filePath, text);
      } finally {
        release?.();
      }
    },
    close: async (): Promise<void> => {
      await pending;
    },
  };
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
    runElevatedWinget: async (request) => {
      const transcript = await openUpdateTranscript(request.homeDir, "winget");
      return runElevatedWinget(request, transcript.path);
    },
    listMsys2Processes: () => listHostMsys2Processes(capture, process.pid),
    isElevated: async () => {
      const check = await capture({
        executable: "powershell.exe",
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
        ],
      });
      const elevated = check.stdout.trim();
      if (check.exitCode !== 0 || !/^(?:True|False)$/u.test(elevated)) {
        throw new Error(
          "Could not determine whether Windows update is elevated.",
        );
      }
      return elevated === "True";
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
