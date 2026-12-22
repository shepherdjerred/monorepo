const KOMETA_CONFIG_PATH = "/etc/kometa/config.yml";
const MAINTENANCE_WORKDIR = "/tmp";

/**
 * Where the CI cache claims are mounted into the maintenance worker.
 *
 * Must match the volume mounts in
 * packages/homelab/.../resources/woodpecker/maintenance-worker.ts. A mismatch
 * is not subtle -- the subprocess fails on a missing path -- but it is the
 * kind of mismatch a namespace rename introduces silently, so both ends name
 * the other.
 */
const CI_CACHE_ROOT = "/woodpecker";
const CI_MAINTENANCE_SCRIPTS = `${CI_CACHE_ROOT}/maintenance`;
const INHERITED_ENVIRONMENT_KEYS = [
  "HOME",
  "LANG",
  "LC_ALL",
  "NO_COLOR",
  "PATH",
  "SSL_CERT_FILE",
  "TMPDIR",
] as const;

/**
 * Kinds are also the `maintenance_job` metric label, so these strings are the
 * contract with the alerts in the homelab monitoring rules --
 * CI_BUN_CACHE_GC_ACTIVITY there must match `ci-bun-cache-gc` here, or the
 * staleness alert watches a job nothing reports.
 */
export type MaintenanceKind =
  | "kometa"
  | "ci-bun-cache-gc"
  | "ci-source-cache-gc"
  | "ci-uv-cache-prune"
  | "ci-tool-cache-prune"
  | "ci-trivy-db-refresh";

/**
 * Label attached to every maintenance subprocess for logs and error messages.
 * `MaintenanceKind` values also key the maintenance metrics via
 * `executeMaintenance`; the extra members label activities that build
 * their commands directly (and own their own reporting) without widening the
 * exhaustive `buildMaintenanceCommand` switch.
 */
export type MaintenanceSubprocessKind =
  | MaintenanceKind
  | "main-vuln-scan"
  | "link-rot-scan";

export type MaintenanceCommand = {
  kind: MaintenanceSubprocessKind;
  command: readonly string[];
  cwd: string;
  env: Record<string, string>;
  secretValues: readonly string[];
};

function requiredEnvironment(name: string): string {
  const value = Bun.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is required for Temporal maintenance`);
  }
  return value;
}

export async function requiredSecretFile(name: string): Promise<string> {
  const path = requiredEnvironment(name);
  const secretFile = Bun.file(path);
  const secretText = await secretFile.text();
  const value = secretText.trim();
  if (value === "") {
    throw new Error(`${name} points to an empty secret file`);
  }
  return value;
}

export function maintenanceCommandEnvironment(
  overrides: Record<string, string>,
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const key of INHERITED_ENVIRONMENT_KEYS) {
    const value = Bun.env[key];
    if (value !== undefined) {
      environment[key] = value;
    }
  }
  Object.assign(environment, overrides);
  return environment;
}

export async function buildMaintenanceCommand(
  kind: MaintenanceKind,
): Promise<MaintenanceCommand> {
  switch (kind) {
    case "kometa": {
      const plexToken = await requiredSecretFile("KOMETA_PLEXTOKEN_FILE");
      const tmdbApiKey = await requiredSecretFile("KOMETA_TMDBAPIKEY_FILE");
      return {
        kind,
        command: ["kometa", "--config", KOMETA_CONFIG_PATH, "--run"],
        cwd: MAINTENANCE_WORKDIR,
        env: maintenanceCommandEnvironment({
          KOMETA_PLEXTOKEN: plexToken,
          KOMETA_TMDBAPIKEY: tmdbApiKey,
          KOMETA_READ_ONLY_CONFIG: "true",
          TZ: "America/Los_Angeles",
        }),
        secretValues: [plexToken, tmdbApiKey],
      };
    }
    case "ci-bun-cache-gc":
      return {
        kind,
        command: ["bash", `${CI_MAINTENANCE_SCRIPTS}/bun-cache-gc.sh`],
        cwd: MAINTENANCE_WORKDIR,
        env: maintenanceCommandEnvironment({
          BUN_INSTALL_CACHE_DIR: `${CI_CACHE_ROOT}/bun-cache/data`,
          BUN_CACHE_LOCK_FILE: `${CI_CACHE_ROOT}/bun-cache-control/.gc.lock`,
          BUN_CACHE_GC_THRESHOLD_PERCENT: "60",
        }),
        secretValues: [],
      };
    case "ci-source-cache-gc":
      return {
        kind,
        command: [
          "flock",
          "-w",
          "600",
          `${CI_CACHE_ROOT}/source-control/gc.lock`,
          "bun",
          `${CI_MAINTENANCE_SCRIPTS}/source-cache-gc.ts`,
        ],
        cwd: MAINTENANCE_WORKDIR,
        env: maintenanceCommandEnvironment({}),
        secretValues: [],
      };
    case "ci-uv-cache-prune":
      return {
        kind,
        command: ["uv", "cache", "prune", "--ci"],
        cwd: MAINTENANCE_WORKDIR,
        env: maintenanceCommandEnvironment({
          UV_CACHE_DIR: `${CI_CACHE_ROOT}/uv-cache`,
        }),
        secretValues: [],
      };
    case "ci-tool-cache-prune":
      return {
        kind,
        command: ["bun", `${CI_MAINTENANCE_SCRIPTS}/tool-cache-gc.ts`],
        cwd: MAINTENANCE_WORKDIR,
        env: maintenanceCommandEnvironment({}),
        secretValues: [],
      };
    case "ci-trivy-db-refresh":
      return {
        kind,
        command: [
          "trivy",
          "image",
          "--download-db-only",
          "--cache-dir",
          `${CI_CACHE_ROOT}/trivy-db`,
        ],
        cwd: MAINTENANCE_WORKDIR,
        env: maintenanceCommandEnvironment({}),
        secretValues: [],
      };
  }
}
