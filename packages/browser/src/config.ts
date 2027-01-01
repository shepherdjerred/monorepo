import { z } from "zod";
import { IdpiBlockModeSchema, type ScopeName } from "#contract/schemas.ts";

export type ProcessEnv = Readonly<Record<string, string | undefined>>;

const SCOPE_ENV_VARS: readonly (readonly [string, ScopeName])[] = [
  ["BROWSER_TOKEN_STREAMBOT", "streambot"],
  ["BROWSER_TOKEN_TEMPORAL", "temporal"],
  ["BROWSER_TOKEN_MEDIA", "media"],
  ["BROWSER_TOKEN_BAZARR", "bazarr"],
  ["BROWSER_TOKEN_HUB", "hub"],
  ["BROWSER_TOKEN_DEVICE", "device"],
  ["BROWSER_TOKEN_LOCAL", "local"],
];

const NonEmptyTrimmedString = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim().length > 0
      ? value.trim()
      : undefined,
  z.string().min(1).optional(),
);

const NonEmptyString = z.preprocess(
  (value) =>
    typeof value === "string" && value.length > 0 ? value : undefined,
  z.string().min(1).optional(),
);

const ChromiumEnvConfigSchema = z.object({
  executablePath: NonEmptyTrimmedString,
  playwrightBrowsersPath: NonEmptyString,
  localAppData: NonEmptyString,
  noSandbox: z.boolean(),
});
export type ChromiumEnvConfig = z.infer<typeof ChromiumEnvConfigSchema>;

const ClusterBootstrapConfigSchema = z.object({
  port: z.number().int().min(1).max(65_535),
  bind: z.string().min(1),
  dataDir: z.string().min(1),
  extensionsDir: z.string().min(1),
  browsersDir: z.string().min(1),
  manifestPath: z.string().min(1),
  flagsDisabled: z.boolean(),
  environment: z.string().min(1),
  hostName: z.string().min(1),
});
type ClusterBootstrapConfig = z.infer<typeof ClusterBootstrapConfigSchema>;

const DaemonEnvConfigSchema = z.object({
  hubUrl: NonEmptyTrimmedString,
  deviceToken: NonEmptyTrimmedString,
  daemonTtlRaw: NonEmptyTrimmedString,
  idpiMode: IdpiBlockModeSchema,
});
type DaemonEnvConfig = z.infer<typeof DaemonEnvConfigSchema>;

const SetupEnvConfigSchema = z.object({
  antiCaptchaApiKey: z.string().optional(),
  requireAntiCaptchaKey: z.boolean(),
});
type SetupEnvConfig = z.infer<typeof SetupEnvConfigSchema>;

/** Returns the current process environment snapshot. */
export function readProcessEnv(): ProcessEnv {
  return Bun.env;
}

/** Returns a string-only copy of the process environment merged with overrides. */
export function buildSubprocessEnv(
  overrides: Readonly<Record<string, string | undefined>> = {},
  env: ProcessEnv = Bun.env,
): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") {
      result[key] = value;
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    result[key] = value;
  }
  return result;
}

export function readDisplayEnv(env: ProcessEnv = Bun.env): string | null {
  return env["DISPLAY"] ?? null;
}

export function setDisplayEnv(display: string): void {
  Bun.env["DISPLAY"] = display;
}

export function loadChromiumEnvConfig(
  env: ProcessEnv = Bun.env,
): ChromiumEnvConfig {
  return ChromiumEnvConfigSchema.parse({
    executablePath: env["BROWSER_EXECUTABLE_PATH"],
    playwrightBrowsersPath: env["PLAYWRIGHT_BROWSERS_PATH"],
    localAppData: env["LOCALAPPDATA"],
    noSandbox: env["BROWSER_NO_SANDBOX"] === "1",
  });
}

export function loadClusterTokens(
  env: ProcessEnv = Bun.env,
): Map<string, ScopeName> {
  const map = new Map<string, ScopeName>();
  for (const [envName, scope] of SCOPE_ENV_VARS) {
    const value = env[envName]?.trim();
    if (value !== undefined && value.length > 0) {
      map.set(value, scope);
    }
  }
  return map;
}

export function loadClusterBootstrapConfig(options: {
  readonly defaultManifestPath: string;
  readonly env?: ProcessEnv | undefined;
}): ClusterBootstrapConfig {
  const env = options.env ?? Bun.env;
  const rawPort = env["PORT"];
  const port = Number(rawPort ?? "7490");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid PORT: ${String(rawPort)}`);
  }
  return ClusterBootstrapConfigSchema.parse({
    port,
    bind: env["HOST"] ?? env["BROWSER_BIND"] ?? "0.0.0.0",
    dataDir: env["BROWSER_DATA_DIR"] ?? "/data",
    extensionsDir: env["BROWSER_EXTENSIONS_DIR"] ?? "/opt/browser-extensions",
    browsersDir: env["BROWSER_BINARIES_DIR"] ?? "/ms-playwright",
    manifestPath:
      env["BROWSER_EXTENSIONS_MANIFEST"] ?? options.defaultManifestPath,
    flagsDisabled: env["FEATURE_FLAGS_MODE"] === "disabled",
    environment: env["ENVIRONMENT"] ?? "production",
    hostName: env["BROWSER_HOST_NAME"] ?? "cluster-browser",
  });
}

export function loadDaemonEnvConfig(
  env: ProcessEnv = Bun.env,
): DaemonEnvConfig {
  const parsedMode = IdpiBlockModeSchema.safeParse(env["BROWSER_IDPI_MODE"]);
  return DaemonEnvConfigSchema.parse({
    hubUrl: env["BROWSER_HUB_URL"],
    deviceToken: env["BROWSER_DEVICE_TOKEN"],
    daemonTtlRaw: env["TOOLKIT_BROWSER_DAEMON_TTL"],
    idpiMode: parsedMode.success ? parsedMode.data : "untrusted-external",
  });
}

export function loadSetupEnvConfig(env: ProcessEnv = Bun.env): SetupEnvConfig {
  return SetupEnvConfigSchema.parse({
    antiCaptchaApiKey: env["ANTI_CAPTCHA_API_KEY"],
    requireAntiCaptchaKey: env["BROWSER_REQUIRE_ANTI_CAPTCHA"] === "1",
  });
}
