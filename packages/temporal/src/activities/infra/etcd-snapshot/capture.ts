import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { PROD_NODE_INTERNAL_IP } from "homelab/src/node-addresses.ts";
import { captureCommand } from "#activities/command-runner.ts";

/** etcd appends the SHA-256 of the database to every snapshot it streams. */
const DIGEST_BYTES = 32;

const SNAPSHOT_INFO =
  /snapshot info: hash [0-9a-f]+, revision (?<revision>\d+), total keys (?<keys>\d+)/u;

export type SnapshotFacts = {
  readonly bytes: number;
  readonly revision: number;
  readonly keys: number;
};

/**
 * Stream a snapshot of the production etcd member to `file`. talosctl opens the
 * result as a database and runs bbolt's consistency check before it prints the
 * revision, so a file it cannot read fails here.
 */
export async function takeSnapshot(
  file: string,
  signal: AbortSignal,
): Promise<Pick<SnapshotFacts, "revision" | "keys">> {
  const { stdout, stderr, exitCode } = await captureCommand(
    [
      "talosctl",
      // The endpoint the NetworkPolicy admits, whatever the talosconfig names.
      "--endpoints",
      PROD_NODE_INTERNAL_IP,
      "--nodes",
      PROD_NODE_INTERNAL_IP,
      "etcd",
      "snapshot",
      file,
    ],
    {
      cwd: "/",
      env: {
        ETCD_SNAPSHOT_S3_ACCESS_KEY_ID: undefined,
        ETCD_SNAPSHOT_S3_SECRET_ACCESS_KEY: undefined,
      },
      signal,
    },
  );
  if (exitCode !== 0) {
    throw new Error(
      `talosctl etcd snapshot exited ${String(exitCode)}: ${stderr.slice(-500)}`,
    );
  }
  return parseSnapshotInfo(stdout);
}

/** Read talosctl's summary, and refuse a snapshot of an empty database. */
export function parseSnapshotInfo(
  stdout: string,
): Pick<SnapshotFacts, "revision" | "keys"> {
  const match = SNAPSHOT_INFO.exec(stdout);
  if (match === null) {
    throw new Error("talosctl reported no snapshot revision");
  }
  const revision = Number(match.groups?.["revision"]);
  const keys = Number(match.groups?.["keys"]);
  if (revision < 1 || keys < 1) {
    throw new Error("The etcd snapshot holds no keys");
  }
  return { revision, keys };
}

/**
 * Check the database against the digest etcd appended to it, which is what
 * `etcdutl snapshot restore` checks. Returns the file's size.
 */
export async function verifySnapshotDigest(file: string): Promise<number> {
  const { size } = await stat(file);
  const databaseBytes = size - DIGEST_BYTES;
  if (databaseBytes <= 0 || databaseBytes % 512 !== 0) {
    throw new Error(
      `Not an etcd snapshot with a digest (${String(size)} bytes)`,
    );
  }
  const hash = createHash("sha256");
  const snapshot = Bun.file(file);
  for await (const chunk of snapshot.slice(0, databaseBytes).stream()) {
    hash.update(chunk);
  }
  const recorded = await snapshot.slice(databaseBytes).bytes();
  if (!hash.digest().equals(recorded)) {
    throw new Error("The etcd snapshot does not match its SHA-256 digest");
  }
  return size;
}
