import path from "node:path";

export const HERMES_REPO_URL =
  "https://github.com/NousResearch/hermes-agent.git";
export const DEFAULT_HERMES_LIGHT_REF = "v1.0.4";

export type SupportedPlatform = "darwin" | "win32";
export type SupportedArch = "arm64" | "x64";

export type InstallOptions = {
  readonly ref: string;
  readonly dryRun: boolean;
  readonly skipFetch: boolean;
  readonly sourceDir?: string;
  readonly installDir?: string;
};

export type HermesLightPaths = {
  readonly sourceDir: string;
  readonly pnpmDir: string;
  readonly installDir: string;
};

export type PnpmArtifact = {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly archiveMember: string;
  readonly binaryName: string;
};

export type VerifiedInstallStamp = {
  readonly commit: string;
  readonly builtAt: string;
  readonly payload: "light";
  readonly distribution: string;
  readonly updateMechanism: string;
};

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;

function expectObjectMap(value: unknown, label: string): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a JSON object`);
  }
  return new Map<string, unknown>(Object.entries(value));
}

function expectNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function expectUrlString(value: unknown, label: string): string {
  const text = expectNonEmptyString(value, label);
  if (!URL.canParse(text)) {
    throw new TypeError(`${label} must be a valid URL`);
  }
  return text;
}

function expectSha256(value: unknown, label: string): string {
  const text = expectNonEmptyString(value, label);
  if (!SHA256_HEX_PATTERN.test(text)) {
    throw new TypeError(`${label} must be a 64-character lowercase hex sha256`);
  }
  return text;
}

const STRIPPED_SIGNING_ENV_KEYS: ReadonlySet<string> = new Set([
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_API_ISSUER",
  "APPLE_NOTARY_PROFILE",
  "APPLE_SIGNING_IDENTITY",
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "CSC_NAME",
  "CSC_KEYCHAIN",
  "AZURE_SIGN_ENDPOINT",
  "AZURE_SIGN_ACCOUNT",
  "AZURE_SIGN_PROFILE",
  "AZURE_SIGN_PUBLISHER",
  "AZURE_CLIENT_ID",
]);

function nextValue(
  argv: readonly string[],
  index: number,
  flag: string,
): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

export function parseCliArgs(argv: readonly string[]): InstallOptions {
  let ref = DEFAULT_HERMES_LIGHT_REF;
  let dryRun = false;
  let skipFetch = false;
  let sourceDir: string | undefined;
  let installDir: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    switch (arg) {
      case "--ref": {
        ref = nextValue(argv, index, "--ref");
        index += 1;
        break;
      }
      case "--source": {
        sourceDir = nextValue(argv, index, "--source");
        index += 1;
        break;
      }
      case "--install-dir": {
        installDir = nextValue(argv, index, "--install-dir");
        index += 1;
        break;
      }
      case "--dry-run": {
        dryRun = true;
        break;
      }
      case "--skip-fetch": {
        skipFetch = true;
        break;
      }
      default: {
        throw new Error(`Unknown option: ${arg}`);
      }
    }
  }

  return {
    ref,
    dryRun,
    skipFetch,
    ...(sourceDir === undefined ? {} : { sourceDir }),
    ...(installDir === undefined ? {} : { installDir }),
  };
}

export function defaultPaths(
  platform: SupportedPlatform,
  homeDir: string,
  localAppDataDir?: string,
): HermesLightPaths {
  if (platform === "darwin") {
    return {
      sourceDir: path.posix.join(homeDir, ".cache", "hermes-light-src"),
      pnpmDir: path.posix.join(homeDir, ".cache", "hermes-light-pnpm"),
      installDir: "/Applications/Hermes Light.app",
    };
  }
  const baseLocal =
    localAppDataDir ?? path.win32.join(homeDir, "AppData", "Local");
  return {
    sourceDir: path.win32.join(baseLocal, "hermes-light-src"),
    pnpmDir: path.win32.join(baseLocal, "hermes-light-pnpm"),
    installDir: path.win32.join(baseLocal, "Programs", "Hermes Light"),
  };
}

export function selectPnpmArtifact(
  rawLockfile: unknown,
  platform: SupportedPlatform,
  arch: SupportedArch,
): PnpmArtifact {
  const root = expectObjectMap(rawLockfile, "pm/lock.json");
  const packages = expectObjectMap(
    root.get("packages"),
    "pm/lock.json packages",
  );
  const pnpm = expectObjectMap(
    packages.get("pnpm"),
    "pm/lock.json packages.pnpm",
  );
  const version = expectNonEmptyString(
    pnpm.get("version"),
    "pm/lock.json packages.pnpm.version",
  );
  const artifacts = expectObjectMap(
    pnpm.get("artifacts"),
    "pm/lock.json packages.pnpm.artifacts",
  );
  const target = `${platform}-${arch}`;
  const candidates = artifacts.get(target);
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error(`No pnpm artifact in pm/lock.json for target ${target}`);
  }
  const primary = expectObjectMap(
    candidates[0],
    `pm/lock.json packages.pnpm.artifacts.${target}[0]`,
  );
  const url = expectUrlString(primary.get("url"), `${target} artifact url`);
  const sha256 = expectSha256(
    primary.get("sha256"),
    `${target} artifact sha256`,
  );
  const binaryName = platform === "win32" ? "pnpm.exe" : "pnpm";
  return {
    version,
    url,
    sha256,
    archiveMember: `package/${binaryName}`,
    binaryName,
  };
}

export function buildLightEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  pnpmDir: string,
  platform: SupportedPlatform,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (STRIPPED_SIGNING_ENV_KEYS.has(key.toUpperCase())) continue;
    result[key] = value;
  }
  const delimiter = platform === "win32" ? ";" : ":";
  const existingPath = result["PATH"] ?? result["Path"] ?? "";
  const combinedPath =
    existingPath.length > 0 ? `${pnpmDir}${delimiter}${existingPath}` : pnpmDir;
  result["PATH"] = combinedPath;
  if (platform === "win32" && "Path" in result) {
    delete result["Path"];
  }
  result["HERMES_DESKTOP_VARIANT"] = "light";
  result["CSC_IDENTITY_AUTO_DISCOVERY"] = "false";
  return result;
}

export function verifyInstallStamp(rawStamp: unknown): VerifiedInstallStamp {
  const stamp = expectObjectMap(rawStamp, "install-stamp.json");
  const payload = stamp.get("payload");
  if (payload !== "light") {
    throw new TypeError(
      `Expected install-stamp.json payload "light", got ${String(payload)}`,
    );
  }
  return {
    commit: expectNonEmptyString(
      stamp.get("commit"),
      "install-stamp.json commit",
    ),
    builtAt: expectNonEmptyString(
      stamp.get("builtAt"),
      "install-stamp.json builtAt",
    ),
    payload: "light",
    distribution: expectNonEmptyString(
      stamp.get("distribution"),
      "install-stamp.json distribution",
    ),
    updateMechanism: expectNonEmptyString(
      stamp.get("updateMechanism"),
      "install-stamp.json updateMechanism",
    ),
  };
}

export function unpackedOutputDir(
  sourceDir: string,
  platform: SupportedPlatform,
  arch: SupportedArch,
): string {
  if (platform === "darwin") {
    const macDir = arch === "arm64" ? "mac-arm64" : "mac";
    return path.posix.join(
      sourceDir,
      "apps",
      "desktop",
      "release",
      macDir,
      "Hermes Light.app",
    );
  }
  return path.win32.join(
    sourceDir,
    "apps",
    "desktop",
    "release",
    "win-unpacked",
  );
}
