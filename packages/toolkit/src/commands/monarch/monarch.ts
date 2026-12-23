import path from "node:path";
import type { MonarchExportLatestManifest } from "@shepherdjerred/ops-model/monarch/export-manifest.ts";
import {
  createS3MonarchExportReader,
  downloadSnapshot,
  type MonarchExportReader,
  type MonarchS3ConnectionOptions,
  readLatestManifest,
  readSnapshotManifest,
  readVerifiedArtifact,
} from "#lib/monarch/exports.ts";
import {
  artifactFilename,
  DEFAULT_MONARCH_EXPORT_BUCKET,
  describeMonarchS3Error,
  type MonarchDownloadFormat,
} from "#lib/monarch/manifest.ts";

export const MONARCH_EXIT_CODES = { ok: 0, error: 2 } as const;

export type MonarchCommandDeps = {
  readonly createReader?: (
    options: MonarchS3ConnectionOptions,
  ) => Promise<MonarchExportReader>;
  readonly out?: (line: string) => void;
  readonly writeRaw?: (bytes: Uint8Array) => void;
  readonly err?: (line: string) => void;
  readonly now?: () => Date;
};

export type MonarchCommonOptions = MonarchS3ConnectionOptions & {
  readonly json?: boolean | undefined;
};

export type MonarchDownloadOptions = MonarchCommonOptions & {
  readonly snapshot?: string | undefined;
  readonly out?: string | undefined;
  readonly format?: MonarchDownloadFormat | undefined;
  readonly decompress?: boolean | undefined;
  readonly force?: boolean | undefined;
};

export type MonarchCatOptions = MonarchS3ConnectionOptions & {
  readonly snapshot?: string | undefined;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatSessionExpiry(
  sessionExpiresAt: number | null,
  now: Date,
): string {
  if (sessionExpiresAt === null) return "unknown";
  const expiresMs = sessionExpiresAt * 1000;
  const remainingDays = Math.floor((expiresMs - now.getTime()) / 86_400_000);
  const iso = new Date(expiresMs).toISOString().slice(0, 10);
  if (remainingDays < 0) return `expired (${iso})`;
  return `${iso} (${String(remainingDays)}d remaining)`;
}

function formatStatusLines(
  manifest: MonarchExportLatestManifest,
  now: Date,
): string[] {
  const lines = [
    `Snapshot:      ${manifest.snapshotId}`,
    `Exported at:   ${manifest.exportedAt}`,
    `Last verified: ${manifest.lastVerifiedAt}`,
    `Counts:        ${String(manifest.transactionCount)} transactions, ${String(manifest.balanceRowCount)} balance rows, ${String(manifest.accountCount)} accounts`,
    `Session exp:   ${formatSessionExpiry(manifest.sessionExpiresAt, now)}`,
    `Content SHA:   ${manifest.contentDigest.slice(0, 16)}…`,
    "Artifacts:",
  ];
  const names = [
    "transactionsCsv",
    "accountBalancesCsv",
    "transactionsJsonZst",
    "accountBalancesJsonZst",
    "accountsJsonZst",
  ] as const;
  for (const name of names) {
    const artifact = manifest.artifacts[name];
    lines.push(
      `  - ${artifactFilename(name).padEnd(26)} ${formatBytes(artifact.bytes).padStart(10)}  (${artifact.key})`,
    );
  }
  return lines;
}

function sinkOut(deps: MonarchCommandDeps): (line: string) => void {
  return (
    deps.out ??
    ((line: string) => {
      console.log(line);
    })
  );
}

function sinkErr(deps: MonarchCommandDeps): (line: string) => void {
  return (
    deps.err ??
    ((line: string) => {
      console.error(line);
    })
  );
}

function bucketName(options: MonarchS3ConnectionOptions): string {
  return (
    options.bucket ??
    Bun.env["MONARCH_EXPORT_S3_BUCKET"] ??
    DEFAULT_MONARCH_EXPORT_BUCKET
  );
}

export async function monarchStatusCommand(
  options: MonarchCommonOptions,
  deps: MonarchCommandDeps = {},
): Promise<number> {
  const out = sinkOut(deps);
  const err = sinkErr(deps);
  try {
    const reader = await (deps.createReader ?? createS3MonarchExportReader)(
      options,
    );
    const manifest = await readLatestManifest(reader);
    if (options.json === true) {
      out(JSON.stringify(manifest, null, 2));
      return MONARCH_EXIT_CODES.ok;
    }
    const now = (deps.now ?? (() => new Date()))();
    for (const line of formatStatusLines(manifest, now)) {
      out(line);
    }
    return MONARCH_EXIT_CODES.ok;
  } catch (error: unknown) {
    err(`Error: ${describeMonarchS3Error(error, bucketName(options))}`);
    return MONARCH_EXIT_CODES.error;
  }
}

export async function monarchListCommand(
  options: MonarchCommonOptions,
  deps: MonarchCommandDeps = {},
): Promise<number> {
  const out = sinkOut(deps);
  const err = sinkErr(deps);
  try {
    const reader = await (deps.createReader ?? createS3MonarchExportReader)(
      options,
    );
    const snapshots = await reader.listSnapshotIds();
    if (options.json === true) {
      out(JSON.stringify({ snapshots }, null, 2));
      return MONARCH_EXIT_CODES.ok;
    }
    if (snapshots.length === 0) {
      out("(no snapshots)");
      return MONARCH_EXIT_CODES.ok;
    }
    for (const id of snapshots) {
      out(id);
    }
    return MONARCH_EXIT_CODES.ok;
  } catch (error: unknown) {
    err(`Error: ${describeMonarchS3Error(error, bucketName(options))}`);
    return MONARCH_EXIT_CODES.error;
  }
}

export async function monarchDownloadCommand(
  options: MonarchDownloadOptions,
  deps: MonarchCommandDeps = {},
): Promise<number> {
  const out = sinkOut(deps);
  const err = sinkErr(deps);
  try {
    const reader = await (deps.createReader ?? createS3MonarchExportReader)(
      options,
    );
    const manifest =
      options.snapshot === undefined
        ? await readLatestManifest(reader)
        : await readSnapshotManifest(reader, options.snapshot);
    const outputDir =
      options.out ?? path.join(".", `monarch-${manifest.snapshotId}`);
    const result = await downloadSnapshot({
      reader,
      manifest,
      outputDir,
      format: options.format ?? "csv",
      decompress: options.decompress === true,
      force: options.force === true,
      onProgress: (line) => {
        err(line);
      },
    });
    if (options.json === true) {
      out(JSON.stringify(result, null, 2));
      return MONARCH_EXIT_CODES.ok;
    }
    out(
      `Snapshot ${result.snapshotId} (${result.exportedAt}) -> ${result.outputDir}`,
    );
    for (const file of result.files) {
      const tag = file.skipped ? "cached" : "downloaded";
      out(`  ${file.path}  (${formatBytes(file.bytes)}, ${tag})`);
    }
    out(`  ${result.manifestPath}`);
    return MONARCH_EXIT_CODES.ok;
  } catch (error: unknown) {
    err(`Error: ${describeMonarchS3Error(error, bucketName(options))}`);
    return MONARCH_EXIT_CODES.error;
  }
}

export async function monarchCatCommand(
  target: string | undefined,
  options: MonarchCatOptions,
  deps: MonarchCommandDeps = {},
): Promise<number> {
  const err = sinkErr(deps);
  const writeRaw =
    deps.writeRaw ??
    ((bytes: Uint8Array) => {
      process.stdout.write(bytes);
    });
  if (
    target !== "transactions" &&
    target !== "balances" &&
    target !== "manifest"
  ) {
    err(
      "Error: target must be 'transactions', 'balances', or 'manifest' (e.g. `toolkit monarch cat transactions`).",
    );
    return MONARCH_EXIT_CODES.error;
  }
  try {
    const reader = await (deps.createReader ?? createS3MonarchExportReader)(
      options,
    );
    const manifest =
      options.snapshot === undefined
        ? await readLatestManifest(reader)
        : await readSnapshotManifest(reader, options.snapshot);
    if (target === "manifest") {
      writeRaw(
        new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
      );
      return MONARCH_EXIT_CODES.ok;
    }
    const artifact =
      target === "transactions"
        ? manifest.artifacts.transactionsCsv
        : manifest.artifacts.accountBalancesCsv;
    const bytes = await readVerifiedArtifact(reader, artifact);
    writeRaw(bytes);
    return MONARCH_EXIT_CODES.ok;
  } catch (error: unknown) {
    err(`Error: ${describeMonarchS3Error(error, bucketName(options))}`);
    return MONARCH_EXIT_CODES.error;
  }
}
