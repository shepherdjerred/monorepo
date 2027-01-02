/**
 * Collision-free loopback port allocation and fixture server verification for
 * Console Audit. Keeps spawned fixture ports strictly below the Linux
 * ephemeral range (32768-60999) and macOS/Windows ephemeral ranges (49152+),
 * so concurrent `port: 0` binds (static servers, framing proxies, Playwright,
 * Chromium, Postgres, internal backends) never steal a port while a fixture is
 * still booting.
 */
import path from "node:path";

export const AUDIT_RELEASE = "console-audit";
export const AUDIT_PORT_START = 20_000;
export const AUDIT_PORT_COUNT = 12_000;

const reservedPorts = new Set<number>();

function randomOffset(size: number): number {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return (bytes[0] ?? 0) % size;
}

function canBindLoopback(port: number): boolean {
  try {
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port,
      socket: {
        data() {
          // Only probing occupancy; nothing connects.
        },
      },
    });
    listener.stop(true);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reserves an unoccupied loopback port in `[20000, 31999]`, distinct from
 * every other port already handed out in this process.
 */
export function allocateLoopbackPort(
  reserved: Set<number> = reservedPorts,
  probe: (port: number) => boolean = canBindLoopback,
): number {
  const start = randomOffset(AUDIT_PORT_COUNT);
  for (let i = 0; i < AUDIT_PORT_COUNT; i += 1) {
    const port = AUDIT_PORT_START + ((start + i) % AUDIT_PORT_COUNT);
    if (reserved.has(port)) continue;
    if (probe(port)) {
      reserved.add(port);
      return port;
    }
  }
  throw new Error(
    `No free loopback port available in ${String(AUDIT_PORT_START)}-${String(AUDIT_PORT_START + AUDIT_PORT_COUNT - 1)}`,
  );
}

/**
 * A health/readiness response must be 2xx and never an HTML SPA fallback
 * (`index.html`), which would mask a mismatched or static-only listener.
 */
export function isHealthResponse(response: Response): boolean {
  if (!response.ok) return false;
  const contentType = (
    response.headers.get("content-type") ?? ""
  ).toLowerCase();
  return !contentType.includes("text/html");
}

export async function probeHealth(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return isHealthResponse(response);
  } catch {
    return false;
  }
}

export async function matchesBuiltClient(
  origin: string,
  repositoryRoot: string,
  directory: string,
  headers?: Readonly<Record<string, string>>,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly reason: string }
> {
  const indexPath = path.join(
    repositoryRoot,
    directory,
    "dist/client/index.html",
  );
  // The compiled client has one release placeholder. Render the same fixed
  // identity the harness received, then compare the complete HTML as before.
  const template = await Bun.file(indexPath).text();
  const expected = template.replace("__CONSOLE_RELEASE__", AUDIT_RELEASE);
  try {
    const response = await fetch(`${origin}/`, {
      ...(headers === undefined ? {} : { headers }),
      redirect: "follow",
    });
    const actual = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        reason: `GET / returned HTTP ${String(response.status)}`,
      };
    }
    if (actual.trim() === expected.trim()) {
      return { ok: true };
    }
    const titleMatch = /<title>([^<]*)<\/title>/iu.exec(actual);
    const seenTitle = titleMatch?.[1] ?? "(no title)";
    return {
      ok: false,
      reason: `GET / served unexpected HTML (${seenTitle}), not ${directory}/dist/client/index.html`,
    };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function readLogTail(
  filePath: string,
  maxLines = 20,
): Promise<string> {
  try {
    const file = Bun.file(filePath);
    if (!(await file.exists())) return "";
    const raw = await file.text();
    const text = raw.trim();
    if (text.length === 0) return "";
    return text.split("\n").slice(-maxLines).join("\n");
  } catch {
    return "";
  }
}

export async function formatLogContext(
  log: string,
  errLog: string,
): Promise<string> {
  const [outTail, errTail] = await Promise.all([
    readLogTail(log),
    readLogTail(errLog),
  ]);
  const parts: string[] = [];
  if (outTail.length > 0) parts.push(`stdout tail:\n${outTail}`);
  if (errTail.length > 0) parts.push(`stderr tail:\n${errTail}`);
  return parts.length === 0 ? "" : `\n${parts.join("\n")}`;
}

export type HarnessReadinessCheck = {
  readonly id: string;
  readonly origin: string;
  readonly readyPath: string;
  readonly repositoryRoot: string;
  readonly clientDir: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly log: string;
  readonly errLog: string;
  readonly exitCode: () => number | null;
  readonly timeoutMs: number;
  readonly pollMs: number;
};

/**
 * Waits until a spawned harness is alive, answers `readyPath` with a non-HTML
 * 2xx response, and serves its own built `dist/client/index.html` at `/`.
 */
export async function waitForHarnessReady(
  check: HarnessReadinessCheck,
): Promise<void> {
  let lastMismatch = "";
  const deadline = Date.now() + check.timeoutMs;
  while (Date.now() < deadline) {
    const code = check.exitCode();
    if (code !== null) {
      const detail = await formatLogContext(check.log, check.errLog);
      throw new Error(
        `${check.id} exited with ${String(code)} before ${check.readyPath} answered; see ${check.log} and ${check.errLog}${detail}`,
      );
    }
    if (await probeHealth(`${check.origin}${check.readyPath}`)) {
      const clientCheck = await matchesBuiltClient(
        check.origin,
        check.repositoryRoot,
        check.clientDir,
        check.headers,
      );
      if (clientCheck.ok && check.exitCode() === null) return;
      if (!clientCheck.ok) lastMismatch = clientCheck.reason;
    }
    await Bun.sleep(check.pollMs);
  }
  const detail = await formatLogContext(check.log, check.errLog);
  const mismatch =
    lastMismatch.length > 0 ? ` (last client check: ${lastMismatch})` : "";
  throw new Error(
    `${check.id} did not answer ${check.readyPath} within ${String(check.timeoutMs / 1000)}s${mismatch}; see ${check.log}${detail}`,
  );
}
