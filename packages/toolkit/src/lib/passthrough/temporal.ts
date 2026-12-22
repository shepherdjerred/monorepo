import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const TEMPORAL_HOMELAB_ADDRESS = "temporal.tailnet-1a49.ts.net:443";
export const TEMPORAL_HOMELAB_NAMESPACE = "prod";
export const TEMPORAL_HOMELAB_TLS = "true";

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolve the Temporal CLI config path for `platform`, matching Go's
 * `os.UserConfigDir()` (`%APPDATA%\temporalio\temporal.toml` on Windows,
 * `~/Library/Application Support/temporalio/temporal.toml` on macOS,
 * `${XDG_CONFIG_HOME:-~/.config}/temporalio/temporal.toml` on Linux).
 */
export function temporalConfigPath(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const explicit = nonEmpty(env["TEMPORAL_CONFIG_FILE"]);
  if (explicit !== undefined) {
    return explicit;
  }
  const home =
    platform === "win32"
      ? (nonEmpty(env["USERPROFILE"]) ?? nonEmpty(env["HOME"]) ?? os.homedir())
      : (nonEmpty(env["HOME"]) ?? os.homedir());
  if (platform === "win32") {
    const appData =
      nonEmpty(env["APPDATA"]) ?? path.win32.join(home, "AppData", "Roaming");
    return path.win32.join(appData, "temporalio", "temporal.toml");
  }
  if (platform === "darwin") {
    return path.posix.join(
      home,
      "Library",
      "Application Support",
      "temporalio",
      "temporal.toml",
    );
  }
  const xdgConfigHome =
    nonEmpty(env["XDG_CONFIG_HOME"]) ?? path.posix.join(home, ".config");
  return path.posix.join(xdgConfigHome, "temporalio", "temporal.toml");
}

function hasRecordKey(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  return Reflect.get(value, key);
}

/**
 * True when the platform's `temporal.toml` exists and defines `[profile.<name>]`.
 */
export function hasTemporalProfile(
  profileName: string,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const configPath = temporalConfigPath(env, platform);
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch {
    return false;
  }
  try {
    const parsed: unknown = Bun.TOML.parse(raw);
    const profiles = hasRecordKey(parsed, "profile");
    const target = hasRecordKey(profiles, profileName);
    return typeof target === "object" && target !== null;
  } catch {
    return false;
  }
}

export function hasTemporalHomelabProfile(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return hasTemporalProfile("homelab", env, platform);
}
