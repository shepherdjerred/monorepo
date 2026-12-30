import { readFile } from "node:fs/promises";
import path from "node:path";
import type { BunPlugin, OnLoadArgs } from "bun";

const DAEMON_DIR = path.resolve(import.meta.dir, "..");
const NEEDLE = 'typeof meta.resolve !== "function"';
const REPLACEMENT =
  'typeof meta.resolve !== "function" || String(meta.url).includes("$bunfs")';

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
    plugins: [bunfsGrpcPeerPlugin],
  });
  if (!result.success) {
    const msgs = result.logs.map((l) => l.message).join("\n");
    throw new Error(`Failed to compile iris-daemon:\n${msgs}`);
  }
}

await buildDaemonBinary();
