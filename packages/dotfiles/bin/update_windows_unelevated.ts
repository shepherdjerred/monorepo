import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Command, RunCommand } from "./update-command.ts";
import type { CaptureCommand, CommandOutput } from "./update_windows_core.ts";

const POWERSHELL = String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`;

type PayloadPaths = {
  readonly payloadPath: string;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly directory: string;
};

async function writePayload(command: Command): Promise<PayloadPaths> {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "dotfiles-unelevated-"),
  );
  const payloadPath = path.join(directory, "payload.json");
  const stdoutPath = path.join(directory, "stdout.txt");
  const stderrPath = path.join(directory, "stderr.txt");
  await writeFile(stdoutPath, "");
  await writeFile(stderrPath, "");
  await writeFile(
    payloadPath,
    JSON.stringify({
      executable: command.executable,
      args: command.args,
      stdoutPath,
      stderrPath,
    }),
  );
  return { payloadPath, stdoutPath, stderrPath, directory };
}

function powershellArgs(payloadPath: string): string[] {
  return [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    path.join(import.meta.dirname, "update_windows_unelevated.ps1"),
    "-PayloadPath",
    payloadPath,
  ];
}

export async function runCommandUnelevated(
  runCommand: RunCommand,
  command: Command,
): Promise<void> {
  const paths = await writePayload(command);
  try {
    await runCommand({
      executable: POWERSHELL,
      args: powershellArgs(paths.payloadPath),
      allowedExitCodes: command.allowedExitCodes ?? [0],
    });
  } finally {
    await rm(paths.directory, { recursive: true, force: true });
  }
}

// Windows PowerShell 5.1 `>` writes UTF-16LE with a BOM. Decode that before
// UTF-8 so a captured winget table is not read as interleaved NUL bytes.
export function decodePowerShellCapture(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export async function captureCommandUnelevated(
  captureCommand: CaptureCommand,
  command: Command,
): Promise<CommandOutput> {
  const paths = await writePayload(command);
  try {
    const result = await captureCommand({
      executable: POWERSHELL,
      args: powershellArgs(paths.payloadPath),
    });
    const stdout = decodePowerShellCapture(
      new Uint8Array(await Bun.file(paths.stdoutPath).arrayBuffer()),
    );
    const stderr = decodePowerShellCapture(
      new Uint8Array(await Bun.file(paths.stderrPath).arrayBuffer()),
    );
    return {
      stdout: stdout.length > 0 ? stdout : result.stdout,
      stderr: stderr.length > 0 ? stderr : result.stderr,
      exitCode: result.exitCode,
    };
  } finally {
    await rm(paths.directory, { recursive: true, force: true });
  }
}

export function bindUnelevatedRunners(
  runCommand: RunCommand,
  captureCommand: CaptureCommand,
): {
  runUnelevated: RunCommand;
  captureUnelevated: CaptureCommand;
} {
  return {
    runUnelevated: (command) => runCommandUnelevated(runCommand, command),
    captureUnelevated: (command) =>
      captureCommandUnelevated(captureCommand, command),
  };
}
