import { readFile } from "node:fs/promises";
import path from "node:path";
import type { BunPlugin, OnLoadArgs } from "bun";

const DAEMON_DIR = path.resolve(import.meta.dir, "..");
const REPO_ROOT = path.resolve(DAEMON_DIR, "..", "..");
const NEEDLE = 'typeof meta.resolve !== "function"';
const REPLACEMENT =
  'typeof meta.resolve !== "function" || String(meta.url).includes("$bunfs")';

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed !== "" ? trimmed : undefined;
}

function runGit(args: readonly string[]): string | undefined {
  try {
    const proc = Bun.spawnSync(["git", ...args], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    return proc.exitCode === 0 ? nonEmpty(proc.stdout.toString()) : undefined;
  } catch {
    return undefined;
  }
}

function formatBuildStamp(now: Date): string {
  const y = String(now.getUTCFullYear());
  const mo = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  const h = String(now.getUTCHours()).padStart(2, "0");
  const mi = String(now.getUTCMinutes()).padStart(2, "0");
  return `${y}.${mo}.${d}-${h}${mi}`;
}

function resolveBuildDefines(): Record<string, string> {
  const now = new Date();
  const builtAt = nonEmpty(Bun.env["IRIS_BUILD_TIME"]) ?? now.toISOString();
  const rawCommit =
    nonEmpty(Bun.env["IRIS_BUILD_COMMIT"]) ??
    runGit(["rev-parse", "--short=8", "HEAD"]) ??
    "unknown";
  const dirty =
    runGit([
      "status",
      "--porcelain",
      "--",
      "packages/iris-daemon",
      "packages/iris-web",
      "packages/iris-ui",
      "packages/iris-protocol",
    ]) !== undefined;
  const commit =
    dirty && !rawCommit.endsWith("-dirty") ? `${rawCommit}-dirty` : rawCommit;
  const version =
    nonEmpty(Bun.env["IRIS_BUILD_VERSION"]) ??
    `${formatBuildStamp(now)}+${rawCommit.replace(/-dirty$/u, "")}${dirty ? "*" : ""}`;
  return {
    IRIS_BUILD_VERSION_DEFINE: JSON.stringify(version),
    IRIS_BUILD_COMMIT_DEFINE: JSON.stringify(commit),
    IRIS_BUILD_TIME_DEFINE: JSON.stringify(builtAt),
  };
}

/**
 * `@photon-ai/advanced-imessage` guards `createGrpcClient()` with a runtime
 * `import.meta.resolve(peer)` loop over `nice-grpc`, `nice-grpc-common`, and
 * `@grpc/grpc-js`. Inside a `bun build --compile` single-file binary those
 * packages are already statically bundled inside `/$bunfs`, so disk-only
 * `import.meta.resolve` fails falsely. Skip only the `$bunfs` pre-check so the
 * bundled `client-*.js` gRPC implementation loads normally.
 */
const bunfsGrpcPeerPlugin: BunPlugin = {
  name: "bunfs-grpc-peer-check",
  setup(build) {
    build.onLoad(
      {
        filter: /@photon-ai[/\\]advanced-imessage[/\\]dist[/\\]chunk-.*\.js$/u,
      },
      async (args: OnLoadArgs) => {
        const contents = await readFile(args.path, "utf8");
        if (!contents.includes("assertPeersResolvable")) return;
        if (!contents.includes(NEEDLE)) {
          throw new Error(
            `Expected ${NEEDLE} inside ${args.path}; update bunfsGrpcPeerPlugin for this @photon-ai/advanced-imessage version.`,
          );
        }
        return {
          contents: contents.replace(NEEDLE, REPLACEMENT),
          loader: "js",
        };
      },
    );
  },
};

async function buildDaemonBinary(): Promise<void> {
  const result = await Bun.build({
    entrypoints: [path.join(DAEMON_DIR, "src", "index.ts")],
    compile: {
      outfile: path.join(DAEMON_DIR, "dist", "iris-daemon"),
    },
    define: resolveBuildDefines(),
    plugins: [bunfsGrpcPeerPlugin],
  });
  if (!result.success) {
    const msgs = result.logs.map((l) => l.message).join("\n");
    throw new Error(`Failed to compile iris-daemon:\n${msgs}`);
  }
}

await buildDaemonBinary();
