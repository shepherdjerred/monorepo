import { lstat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { spawnCapture } from "#lib/spawn-capture.ts";

const macPaths = [
  ".local/bin/brim",
  ".local/bin/cursor",
  ".local/bin/cursor-agent",
  ".local/bin/vibe",
  ".local/bin/vibe-acp",
  ".pinchtab",
  ".local/state/pinchtab",
  "Library/Application Support/pinchtab",
];
const brewPaths = [
  "/Applications/Brim.app",
  "/Applications/Cursor.app",
  "/opt/homebrew/bin/kimi",
  "/opt/homebrew/bin/pinchtab",
];
const macLabels = [
  "com.jerred.brim-collector",
  "com.jerred.brim-sync",
  "com.sjerred.brim-collector",
];
const windowsPaths = [
  ".pinchtab",
  ".local/bin/brim.exe",
  ".local/bin/pinchtab.exe",
  ".local/bin/pinchtab-server.pyw",
  "AppData/Local/cursor-agent",
  "AppData/Local/pinchtab",
  "AppData/Roaming/pinchtab",
];
const windowsTasks = ["PinchTab", "BrimSyncPush"];

type Status = "absent" | "installed" | "running" | "unknown";
type Finding = {
  readonly kind: "path" | "launch-agent" | "scheduled-task";
  readonly target: string;
  readonly status: Status;
};

async function pathStatus(target: string): Promise<Status> {
  try {
    await lstat(target);
    return "installed";
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT"
      ? "absent"
      : "unknown";
  }
}

async function launchStatus(target: string): Promise<Status> {
  const result = await spawnCapture(["launchctl", "print", target]);
  if (result.exitCode === 0) {
    return /^\s*state = running\s*$/mu.test(result.stdout)
      ? "running"
      : "installed";
  }
  return result.exitCode === 113 ? "absent" : "unknown";
}

async function taskStatus(target: string): Promise<Status> {
  const result = await spawnCapture([
    "pwsh",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `$ErrorActionPreference = 'Stop'; $task = Get-ScheduledTask | Where-Object TaskName -EQ '${target}'; if ($task.State -contains 'Running') { 'running' } elseif ($task) { 'installed' } else { 'absent' }`,
  ]);
  const status = result.stdout.trim();
  return result.exitCode === 0 &&
    (status === "running" || status === "installed" || status === "absent")
    ? status
    : "unknown";
}

async function inspect(
  kind: Finding["kind"],
  targets: readonly string[],
  getStatus: (target: string) => Promise<Status>,
): Promise<Finding[]> {
  return await Promise.all(
    targets.map(async (target) => ({
      kind,
      target,
      status: await getStatus(target).catch(() => "unknown" as const),
    })),
  );
}

export async function handleRetiredTools(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { json: { type: "boolean" } },
  });
  const home = homedir();
  const platform = process.platform;
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error(
      "Retired workstation tool checks support macOS and Windows",
    );
  }
  let findings: Finding[];
  switch (platform) {
    case "darwin":
      findings = [
        ...(await inspect(
          "path",
          [...macPaths.map((name) => path.join(home, name)), ...brewPaths],
          pathStatus,
        )),
        ...(await inspect(
          "launch-agent",
          macLabels.map((label) => `gui/${String(userInfo().uid)}/${label}`),
          launchStatus,
        )),
      ];
      break;
    case "win32":
      findings = [
        ...(await inspect(
          "path",
          windowsPaths.map((name) => path.join(home, name)),
          pathStatus,
        )),
        ...(await inspect("scheduled-task", windowsTasks, taskStatus)),
      ];
      break;
  }
  if (values.json === true) {
    console.log(JSON.stringify({ platform, findings }, null, 2));
    return;
  }
  for (const { target, status } of findings) {
    console.log(`${status}\t${target}`);
  }
}
