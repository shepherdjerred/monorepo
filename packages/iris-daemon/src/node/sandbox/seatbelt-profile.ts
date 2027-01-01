import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { IrisDaemonConfig } from "#src/config/paths.ts";

/**
 * The macOS Seatbelt profile for everything Iris's model runs. It denies by
 * default, so a program installed later starts out unreachable. Rules are
 * matched last to first: a later rule overrides an earlier one.
 */

function escapeSb(targetPath: string): string {
  return targetPath
    .replaceAll("\\", String.raw`\\`)
    .replaceAll('"', String.raw`\"`);
}

export async function resolvePathAliases(
  targetPath: string,
): Promise<readonly string[]> {
  const set = new Set<string>([targetPath]);
  if (targetPath.startsWith("/var/")) {
    set.add(`/private${targetPath}`);
  } else if (targetPath.startsWith("/private/var/")) {
    set.add(targetPath.slice("/private".length));
  }
  try {
    set.add(await realpath(targetPath));
  } catch (error) {
    // It may not exist yet, or may be inside a folder only root can open.
    const code = z.object({ code: z.string() }).safeParse(error).data?.code;
    if (code !== "ENOENT" && code !== "EACCES") throw error;
  }
  return [...set];
}

/** Private temp and cache folders, so nothing Iris writes is used outside. */
export function sandboxDirs(irisHome: string): {
  readonly root: string;
  readonly tmp: string;
  readonly cache: string;
} {
  const root = path.join(irisHome, "sandbox");
  return { root, tmp: path.join(root, "tmp"), cache: path.join(root, "cache") };
}

/** Readable parts of the home folder. Everything else in it is hidden. */
function homeReadAllowSubpaths(home: string): string[] {
  return [
    ...["Desktop", "Documents", "Downloads", "git"].map((name) =>
      path.join(home, name),
    ),
    // Language runtimes and tools.
    path.join(home, ".bun", "bin"),
    path.join(home, ".local", "bin"),
    path.join(home, ".local", "share", "mise"),
    path.join(home, ".local", "share", "uv"),
    path.join(home, ".config", "mise"),
    path.join(home, ".agents", "skills"),
    path.join(home, "Library", "Fonts"),
  ];
}

export function buildReadDenySubpaths(
  home: string,
  config: IrisDaemonConfig,
): string[] {
  return [
    config.secretsDir,
    config.runDir,
    "/var/lib/iris-vault",
    "/private/var/lib/iris-vault",
    "/var/run/iris-vault",
    "/private/var/run/iris-vault",
    path.join(home, ".toolkit", "browser"),
    // The mc daemon behind this socket holds the live tsmc bridge token.
    path.join(home, ".toolkit", "mc"),
    // These daemons are signed in as the Storm bot and as Jerred.
    path.join(home, ".toolkit", "discord"),
    path.join(home, "Library", "Keychains"),
    path.join(home, "Library", "Messages"),
    path.join(home, "Library", "Mail"),
    path.join(home, "Library", "Group Containers", "2BUA8C4S2C.com.1password"),
    path.join(home, ".ssh"),
    path.join(home, ".config", "op"),
    path.join(home, ".aws"),
  ];
}

/**
 * System services ordinary command-line programs use. None can start a
 * program, control an app, or read the Keychain. Add one only when a tool
 * fails without it, and check that it can do none of those.
 */
const MACH_SERVICES = [
  // User and group names.
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.opendirectoryd.membership",
  // Logging and system notifications.
  "com.apple.logd",
  "com.apple.system.logger",
  "com.apple.diagnosticd",
  "com.apple.system.notification_center",
  // Certificate checks.
  "com.apple.trustd",
  "com.apple.trustd.agent",
  "com.apple.TrustEvaluationAgent",
  // Fonts, for documents and charts.
  "com.apple.fonts",
  "com.apple.FontObjectsServer",
  // File types, for image conversion. Read-only: "modifydb" stays blocked.
  "com.apple.lsd.mapdb",
] as const;

/** `UUID`, `.UUID-abc123` or `tmp.abcDEF1234`: other programs' files here can't be guessed or listed. */
const RANDOM_TEMP_FILE =
  '#"^/private/var/folders/[^/]+/[^/]+/T/[.]?[0-9A-F]+-[0-9A-F]+-[0-9A-F]+-[0-9A-F]+-[0-9A-F]+(-[A-Za-z0-9]+)?$" #"^/private/var/folders/[^/]+/[^/]+/T/tmp[.][A-Za-z0-9]{10}$"';

async function subpathRules(
  verb: "allow" | "deny",
  operation: string,
  paths: readonly string[],
): Promise<string[]> {
  const aliases = await Promise.all(
    paths.map((entry) => resolvePathAliases(entry)),
  );
  return [...new Set(aliases.flat())].map(
    (alias) => `(${verb} ${operation} (subpath "${escapeSb(alias)}"))`,
  );
}

const WRITABLE_BRAIN_DOCS = [
  "MEMORY.md",
  "SOUL.md",
  "HEARTBEAT.md",
  "PROACTIVE_PREFERENCES.md",
] as const;

async function buildBrainWriteAllowRules(
  config: IrisDaemonConfig,
  allowBrainWrites: boolean,
): Promise<readonly string[]> {
  if (!allowBrainWrites) return [];
  const docAliases = await Promise.all(
    WRITABLE_BRAIN_DOCS.map((docName) =>
      resolvePathAliases(path.join(config.irisHome, docName)),
    ),
  );
  const literalRules = [...new Set(docAliases.flat())].map(
    (alias) => `(allow file-write* (literal "${escapeSb(alias)}"))`,
  );
  const skillAliases = await resolvePathAliases(
    path.join(config.irisHome, "skills"),
  );
  const skillRules = skillAliases.map(
    (alias) => `(allow file-write* (subpath "${escapeSb(alias)}"))`,
  );
  return [...literalRules, ...skillRules];
}

export async function buildSeatbeltProfile(
  config: IrisDaemonConfig,
  options: {
    readonly sessionDir?: string | undefined;
    readonly proxyPort: number;
    readonly allowBrainWrites?: boolean | undefined;
  },
): Promise<string> {
  const home = os.homedir();
  const dirs = sandboxDirs(config.irisHome);
  const sessionDir = options.sessionDir?.trim() ?? "";
  const writable = [
    config.workspaceDir,
    dirs.tmp,
    dirs.cache,
    ...(sessionDir === "" ? [] : [sessionDir]),
  ];
  const allowBrainWrites = options.allowBrainWrites ?? true;
  const [hidden, readable, writes, denied, brokerAliases, brainWriteRules] =
    await Promise.all([
      subpathRules("deny", "file-read*", [
        "/Users",
        "/Volumes",
        "/private/tmp",
        "/private/var/folders",
        "/private/var/root",
      ]),
      subpathRules("allow", "file-read*", [
        ...homeReadAllowSubpaths(home),
        config.irisHome,
        config.binDir,
      ]),
      subpathRules("allow", "file-read* file-write*", writable),
      subpathRules(
        "deny",
        "file-read* file-write*",
        buildReadDenySubpaths(home, config),
      ),
      resolvePathAliases(config.brokerSocketPath),
      buildBrainWriteAllowRules(config, allowBrainWrites),
    ]);

  return [
    "(version 1)",
    "(deny default)",
    ";; Programs may run, but only as children in this sandbox",
    "(allow process-exec process-fork)",
    ";; launchd refuses new jobs from here, but could still restart existing ones",
    '(deny process-exec (literal "/bin/launchctl"))',
    "(allow signal process-info* (target same-sandbox))",
    "(allow sysctl-read system-info)",
    "(allow pseudo-tty)",
    "(allow ipc-posix-sem)",
    '(allow ipc-posix-shm-read* (ipc-posix-name "apple.shm.notification_center"))',
    `(allow mach-lookup ${MACH_SERVICES.map((name) => `(global-name "${name}")`).join(" ")})`,
    ";; Reads: the system and a list of home folders",
    "(allow file-read*)",
    ...hidden,
    "(allow file-read-metadata)",
    ...readable,
    ";; Writes: this chat, the workspace, Brain docs/skills, and private temp and cache folders",
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (subpath "/dev/fd"))',
    ...brainWriteRules,
    ...writes,
    ";; Image tools and mktemp write randomly named files here whatever TMPDIR says",
    `(allow file-read* file-write* (regex ${RANDOM_TEMP_FILE}))`,
    ";; Credentials and the daemons that hold them",
    ...denied,
    ";; Network: the filtering proxy and the approval broker, nothing else",
    `(allow network-outbound (remote ip "localhost:${String(options.proxyPort)}"))`,
    ...brokerAliases.map(
      (alias) =>
        `(allow network-outbound (remote unix-socket (path-literal "${escapeSb(alias)}")))`,
    ),
    "",
  ].join("\n");
}
