import { fail } from "./script-io.ts";

export type LaunchdSessionProbeResult = {
  status: number;
  stdout: string;
};

export type ConsoleUserSessionRecord = {
  readonly kCGSSessionUserIDKey?: number;
  readonly kCGSSessionOnConsoleKey?: boolean;
  readonly CGSSessionScreenIsLocked?: boolean;
};

export async function probeLaunchdManagerName(): Promise<LaunchdSessionProbeResult> {
  const child = Bun.spawn(["/bin/launchctl", "managername"], {
    stdout: "pipe",
    stderr: "ignore",
    timeout: 5000,
    windowsHide: true,
  });
  const [stdout, status] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  return { status, stdout };
}

export async function probeConsoleUsers(): Promise<
  readonly ConsoleUserSessionRecord[]
> {
  const ioreg = Bun.spawn(["/usr/sbin/ioreg", "-n", "Root", "-d1", "-a"], {
    stdout: "pipe",
    stderr: "ignore",
    timeout: 5000,
    windowsHide: true,
  });
  const [plistBytes, ioregStatus] = await Promise.all([
    new Response(ioreg.stdout).arrayBuffer(),
    ioreg.exited,
  ]);
  if (ioregStatus !== 0 || plistBytes.byteLength === 0) return [];
  const plutil = Bun.spawn(
    ["/usr/bin/plutil", "-extract", "IOConsoleUsers", "json", "-o", "-", "-"],
    {
      stdin: new Uint8Array(plistBytes),
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5000,
      windowsHide: true,
    },
  );
  const [jsonText, plutilStatus] = await Promise.all([
    new Response(plutil.stdout).text(),
    plutil.exited,
  ]);
  if (plutilStatus !== 0) return [];
  const parsed: unknown = JSON.parse(jsonText);
  return Array.isArray(parsed)
    ? parsed.map((entry: unknown) => consoleUserRecord(entry))
    : [];
}

/** Keeps only the three session fields the smoke reads, each with its expected type. */
function consoleUserRecord(entry: unknown): ConsoleUserSessionRecord {
  if (typeof entry !== "object" || entry === null) return {};
  return {
    ...("kCGSSessionUserIDKey" in entry &&
    typeof entry.kCGSSessionUserIDKey === "number"
      ? { kCGSSessionUserIDKey: entry.kCGSSessionUserIDKey }
      : {}),
    ...("kCGSSessionOnConsoleKey" in entry &&
    typeof entry.kCGSSessionOnConsoleKey === "boolean"
      ? { kCGSSessionOnConsoleKey: entry.kCGSSessionOnConsoleKey }
      : {}),
    ...("CGSSessionScreenIsLocked" in entry &&
    typeof entry.CGSSessionScreenIsLocked === "boolean"
      ? { CGSSessionScreenIsLocked: entry.CGSSessionScreenIsLocked }
      : {}),
  };
}

type AquaSessionOptions = {
  probe?: () => Promise<LaunchdSessionProbeResult>;
  consoleUsers?: () => Promise<readonly ConsoleUserSessionRecord[]>;
  uid?: number | undefined;
};

function launchdDomainProblem(
  result: LaunchdSessionProbeResult,
): string | undefined {
  const manager = result.stdout.trim();
  if (manager === "Aqua" && result.status === 0) return undefined;
  const observed =
    result.status === 0
      ? `launchd manager domain "${manager || "<empty>"}"`
      : `/bin/launchctl managername exited ${String(result.status)}`;
  return `current process is in ${observed}`;
}

async function consoleSessionProblem(
  options: AquaSessionOptions | undefined,
): Promise<string | undefined> {
  try {
    const uid = options?.uid ?? process.getuid?.();
    const users = await (options?.consoleUsers ?? probeConsoleUsers)();
    const match =
      uid === undefined
        ? users[0]
        : users.find((entry) => entry.kCGSSessionUserIDKey === uid);
    if (match?.kCGSSessionOnConsoleKey === false) {
      return "console session is off-console (kCGSSessionOnConsoleKey=false)";
    }
    if (match?.CGSSessionScreenIsLocked === true) {
      return "macOS console screen is locked (CGSSessionScreenIsLocked=true; SwiftUI WindowGroup scenes do not realize while locked)";
    }
  } catch {
    // Fall through if ioreg/plutil is unavailable in synthetic test environments.
  }
  return undefined;
}

/**
 * AppKit/SwiftUI apps launched via Launch Services (`open -g -j -n`) require an
 * unlocked on-console `Aqua` GUI session so WindowServer realizes the
 * `WindowGroup` scene and runs `.task { await store.start() }`. Headless local
 * agent shells either run in `Background`/`System` launchd domains or on a
 * screen-locked remote Mac (`CGSSessionScreenIsLocked = true`).
 */
export async function inspectAquaGuiSession(
  options?: AquaSessionOptions,
): Promise<{ available: true } | { available: false; reason: string }> {
  const probe = options?.probe ?? probeLaunchdManagerName;
  let result: LaunchdSessionProbeResult;
  try {
    result = await probe();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      available: false,
      reason: `/bin/launchctl managername failed (${detail})`,
    };
  }
  const domainProblem = launchdDomainProblem(result);
  if (domainProblem !== undefined) {
    return { available: false, reason: domainProblem };
  }
  if (options?.probe === undefined || options.consoleUsers !== undefined) {
    const consoleProblem = await consoleSessionProblem(options);
    if (consoleProblem !== undefined) {
      return { available: false, reason: consoleProblem };
    }
  }
  return { available: true };
}

export async function hasAquaGuiSession(
  probe: () => Promise<LaunchdSessionProbeResult> = probeLaunchdManagerName,
  consoleUsers?: () => Promise<readonly ConsoleUserSessionRecord[]>,
): Promise<boolean> {
  const status = await inspectAquaGuiSession({
    probe,
    ...(consoleUsers === undefined ? {} : { consoleUsers }),
  });
  return status.available;
}

export async function requireAquaGuiSession(
  probe: () => Promise<LaunchdSessionProbeResult> = probeLaunchdManagerName,
  consoleUsers?: () => Promise<readonly ConsoleUserSessionRecord[]>,
): Promise<void> {
  const status = await inspectAquaGuiSession({
    probe,
    ...(consoleUsers === undefined ? {} : { consoleUsers }),
  });
  if (!status.available) {
    fail(
      `Release launch smoke requires an unlocked macOS Aqua GUI session to realize WindowServer scenes, ` +
        `but ${status.reason}. Run mac:smoke from an unlocked interactive desktop session.`,
    );
  }
}
