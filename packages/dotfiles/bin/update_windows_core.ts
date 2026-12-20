import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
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
  // Present on the real updater. Runs the command with the interactive
  // desktop token so user-scope winget is not rejected on an Admin shell.
  readonly runUnelevated?: RunCommand;
  readonly captureUnelevated?: CaptureCommand;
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

async function pipeThrough(
  prefix: string,
  readable: ReadableStream<Uint8Array>,
  writable: typeof Bun.stdout,
  record?: (text: string) => Promise<void>,
): Promise<void> {
  const decoder = new TextDecoder();
  for await (const chunk of readable) {
    const text = `${prefix} ${decoder.decode(chunk)}`;
    if (record !== undefined) {
      await record(text);
    }
    await writable.write(new TextEncoder().encode(text));
  }
}

export async function run(
  { executable, args, cwd, allowedExitCodes = [0] }: Command,
  record?: (text: string) => Promise<void>,
): Promise<void> {
  const prefix = `[${executable} ${args.join(" ")}]`;
  // Chezmoi reads prompts from stdin ("changed since chezmoi last wrote it").
  // A hidden console plus a piped stdout shows the prompt and then never
  // receives keystrokes. Inherit stdin and keep the console attached.
  // Chezmoi's conflict prompt needs the console attached. Hiding the window
  // swallows that prompt, so this spawn is exempt from windowsHide.
  // oxlint-disable-next-line custom-rules/require-windows-hide
  const proc = Bun.spawn([executable, ...args], {
    stdin: "inherit",
    stdout: "pipe",
    stderr: "pipe",
    ...(cwd === undefined ? {} : { cwd }),
  });
  await Promise.all([
    pipeThrough(prefix, proc.stdout, Bun.stdout, record),
    pipeThrough(prefix, proc.stderr, Bun.stderr, record),
  ]);
  const exitCode = await proc.exited;
  if (!allowedExitCodes.includes(exitCode)) {
    throw new Error(`${prefix} exited with code ${exitCode.toString()}`);
  }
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
): Promise<UpdateTranscript> {
  const dir = updateLogDir(homeDir);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(
    dir,
    `update-${updateLogStamp(new Date())}-${process.pid.toString()}.log`,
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
