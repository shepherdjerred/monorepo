/**
 * TEMPORARY: releases PinchTab leases left on a device.
 *
 * Nothing in this repository creates a `pinchtab` lease anymore; `toolkit
 * screenshot` uses the first-party browser. An older toolkit binary may still
 * have left lease files behind, so `toolkit tend` closes the tab or revokes the
 * session each one names. It never starts, stops, or kills the PinchTab daemon,
 * and it never touches a browser profile.
 *
 * Delete this file, the `pinchtab` lease kind, and their callers once PinchTab
 * is uninstalled from every device.
 */
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { BrowserLeaseTeardownResult } from "#lib/browser/spawn.ts";

const DEFAULT_PORT = "9867";
const HTTP_TIMEOUT_MS = 30_000;

export type LegacyPinchtabOptions = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly homeDir?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
};

type Connection = {
  readonly baseUrl: string;
  readonly token: string | undefined;
};

const ConfigFileSchema = z.looseObject({
  server: z
    .looseObject({
      port: z.union([z.string(), z.number()]).optional(),
      token: z.string().optional(),
    })
    .optional(),
});

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

function candidateConfigPaths(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  platform: NodeJS.Platform,
): readonly string[] {
  const explicit = nonEmpty(env["PINCHTAB_CONFIG"]);
  if (explicit !== undefined) return [explicit];
  const bases: string[] = [];
  const appData = nonEmpty(env["APPDATA"]);
  if (platform === "win32" || appData !== undefined) {
    bases.push(appData ?? path.join(homeDir, "AppData", "Roaming"));
  }
  const xdgConfigHome = nonEmpty(env["XDG_CONFIG_HOME"]);
  if (platform === "linux" || xdgConfigHome !== undefined) {
    bases.push(xdgConfigHome ?? path.join(homeDir, ".config"));
  }
  bases.push(path.join(homeDir, "Library", "Application Support"));
  return [
    ...bases.map((base) => path.join(base, "pinchtab", "config.json")),
    path.join(homeDir, ".pinchtab", "config.json"),
  ];
}

function resolveHomeDir(
  options: LegacyPinchtabOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): string {
  if (options.homeDir !== undefined) return options.homeDir;
  const fromEnv =
    platform === "win32"
      ? (nonEmpty(env["USERPROFILE"]) ?? nonEmpty(env["HOME"]))
      : nonEmpty(env["HOME"]);
  return fromEnv ?? os.homedir();
}

/** The first config file that exists decides; an unreadable one yields no token. */
async function readConfigServer(
  candidates: readonly string[],
): Promise<{ readonly port?: string; readonly token?: string }> {
  for (const candidate of candidates) {
    const file = Bun.file(candidate);
    if (!(await file.exists())) continue;
    try {
      const { server } = ConfigFileSchema.parse(await file.json());
      const port =
        server?.port === undefined ? undefined : nonEmpty(String(server.port));
      const token = nonEmpty(server?.token);
      return {
        ...(port === undefined ? {} : { port }),
        ...(token === undefined ? {} : { token }),
      };
    } catch {
      return {};
    }
  }
  return {};
}

export async function resolveLegacyPinchtabConnection(
  options: LegacyPinchtabOptions = {},
): Promise<Connection> {
  const env = options.env ?? Bun.env;
  const platform = options.platform ?? process.platform;
  const homeDir = resolveHomeDir(options, env, platform);
  const server = await readConfigServer(
    candidateConfigPaths(env, homeDir, platform),
  );
  // PINCHTAB_SESSION is ignored so teardown cannot act as another agent's session.
  return {
    baseUrl:
      nonEmpty(env["PINCHTAB_SERVER"])?.replace(/\/+$/u, "") ??
      `http://127.0.0.1:${server.port ?? DEFAULT_PORT}`,
    token: nonEmpty(env["PINCHTAB_TOKEN"]) ?? server.token,
  };
}

/** A daemon that cannot be reached has nothing left to release. */
async function release(
  label: string,
  send: () => Promise<Response>,
): Promise<BrowserLeaseTeardownResult> {
  let response: Response;
  try {
    response = await send();
  } catch (error: unknown) {
    return {
      ok: true,
      skipped: true,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  if (response.ok) return { ok: true };
  return response.status === 404
    ? { ok: true, detail: "already absent" }
    : {
        ok: false,
        detail: `${label} returned HTTP ${String(response.status)}`,
      };
}

export async function reapLegacyPinchtabLeaseTarget(
  rawTarget: string,
  options: LegacyPinchtabOptions = {},
): Promise<BrowserLeaseTeardownResult> {
  const target = rawTarget.trim();
  if (target.length === 0) {
    return { ok: true, skipped: true, detail: "empty pinchtab target" };
  }
  const { baseUrl, token } = await resolveLegacyPinchtabConnection(options);
  if (token === undefined) {
    return { ok: true, skipped: true, detail: "PinchTab token not configured" };
  }
  const send = (method: "DELETE" | "POST", route: string) =>
    fetch(`${baseUrl}${route}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  if (target.startsWith("ses_") || target.startsWith("session:")) {
    const id = target.startsWith("session:") ? target.slice(8) : target;
    const route = `/sessions/${encodeURIComponent(id)}`;
    return await release("PinchTab session revoke", async () => {
      const deleted = await send("DELETE", route);
      // PinchTab 0.15.2 has no DELETE route for sessions.
      return deleted.status === 405
        ? await send("POST", `${route}/revoke`)
        : deleted;
    });
  }
  const tabId = target.startsWith("tab:") ? target.slice(4) : target;
  return await release("PinchTab tab close", () =>
    send("POST", `/tabs/${encodeURIComponent(tabId)}/close`),
  );
}
