import { formatDurationCompact } from "#lib/tend/paths.ts";
import type { OsProcessEntry, TcpPortProbe } from "#lib/tend/types.ts";

const BUN_EXECUTABLE_PATTERN = /(?:^|[\s"'\\/])bun(?:\.exe)?(?:[\s"']|$)/iu;
const REPLAY_DEMO_SCRIPT_PATTERN =
  /(?:^|[\s"'\\/])(?:e2e[\\/]serve-demo|[\w-]*(?:replay[-_]?demo|serve[-_]?replay|replay[-_]?server|demo[-_]?server)[\w-]*)\.(?:ts|tsx|js|mjs)\b/iu;

function parseReplayDemoPort(args: string): number | null {
  const patterns = [
    /(?:--port|-p)(?:=|\s+)(\d{2,5})\b/iu,
    /(?:127\.0\.0\.1|localhost):(\d{2,5})\b/iu,
    /(?:serve-demo|replay[-_]?demo|serve[-_]?replay|replay[-_]?server|demo[-_]?server)[\w-]*\.(?:ts|tsx|js|mjs)["']?\s+(\d{2,5})\b/iu,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(args);
    if (match?.[1] !== undefined) {
      const port = Number(match[1]);
      if (Number.isInteger(port) && port >= 1024 && port <= 65_535) {
        return port;
      }
    }
  }
  return null;
}

function matchReplayDemoProcess(
  proc: OsProcessEntry,
): { readonly port: number | null } | null {
  const hay = `${proc.command} ${proc.args}`;
  if (!BUN_EXECUTABLE_PATTERN.test(hay)) {
    return null;
  }
  if (!REPLAY_DEMO_SCRIPT_PATTERN.test(proc.args)) {
    return null;
  }
  return { port: parseReplayDemoPort(proc.args) };
}

export async function classifyReplayDemoProcess(
  proc: OsProcessEntry,
  probePort: TcpPortProbe,
): Promise<{ readonly kind: string; readonly reason: string } | null> {
  const replayDemo = matchReplayDemoProcess(proc);
  if (replayDemo === null) {
    return null;
  }
  const listening =
    replayDemo.port !== null && (await probePort("127.0.0.1", replayDemo.port));
  const portDetail =
    replayDemo.port === null
      ? ""
      : listening
        ? `, listening on 127.0.0.1:${String(replayDemo.port)}`
        : `, port ${String(replayDemo.port)}`;
  return {
    kind: "bun-replay-demo",
    reason: `orphaned Bun replay demo server (PPID=${String(proc.ppid)}, age ${formatDurationCompact(proc.elapsedSeconds * 1000)}${portDetail})`,
  };
}
