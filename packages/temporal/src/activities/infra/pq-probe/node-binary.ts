import path from "node:path";

/** Directories `bun run` prepends to PATH holding a `node` that is Bun itself. */
const BUN_NODE_SHIM_PREFIX = "bun-node-";

/**
 * The real Node binary, never Bun's `node` shim. The probe needs Node because
 * Bun's `tls` cannot report the negotiated group. The worker image runs
 * `bun src/worker.ts` with Node at `/usr/local/bin/node`; `bun run` (local
 * development, `bun --bun vitest`) puts a shim that is Bun itself first on
 * PATH, so skip those directories.
 */
export function resolveNodeBinary(pathVariable = Bun.env["PATH"]): string {
  const directories = (pathVariable ?? "")
    .split(path.delimiter)
    .filter(
      (directory) =>
        directory !== "" &&
        !path.basename(directory).startsWith(BUN_NODE_SHIM_PREFIX),
    );
  const node = Bun.which("node", { PATH: directories.join(path.delimiter) });
  if (node === null) {
    throw new Error(
      "The post-quantum probe needs a real Node binary on PATH (the worker image installs /usr/local/bin/node)",
    );
  }
  return node;
}
