import { parseArgs } from "node:util";
import { z } from "zod";
import {
  MONARCH_EXIT_CODES,
  monarchCatCommand,
  monarchDownloadCommand,
  monarchListCommand,
  monarchStatusCommand,
} from "#commands/monarch/monarch.ts";

const MONARCH_HELP = `Usage: toolkit monarch <status|ls|download|cat> [options]

Download and inspect daily Monarch Money transaction & balance exports from SeaweedFS S3.

Commands:
  status                         Show latest snapshot metadata, row counts, and sizes
  ls                             List dated snapshots in the export bucket (newest first)
  download                       Download snapshot files with SHA-256 verification
  cat <transactions|balances|manifest>
                                 Verify and stream a snapshot CSV or manifest to stdout

Download options:
  --snapshot <id>                Specific snapshot id (e.g. 2026-12-22); default: latest
  --out <dir>                    Destination directory (default: ./monarch-<snapshotId>)
  --format <csv|json|all>        Artifact set to download (default: csv)
  --decompress                   Decompress .json.zst artifacts to .json
  --force                        Re-download even when local files match manifest SHA-256

Common options:
  --json                         Print machine-readable JSON on stdout (progress on stderr)
  --bucket <name>                Override S3 bucket (default: monarch-exports)
  --endpoint <url>               Override S3 endpoint (default: https://seaweedfs-s3.tailnet-1a49.ts.net)
  --profile <name>               Use an explicit AWS profile from ~/.aws/config

Credentials resolve from --profile, then MONARCH_EXPORT_S3_ACCESS_KEY_ID /
MONARCH_EXPORT_S3_SECRET_ACCESS_KEY env vars, then toolkit's brokered SeaweedFS
S3 credentials. Exit codes: 0 ok, 2 usage/auth/S3/checksum error.
`;

const FormatSchema = z.enum(["csv", "json", "all"]);

function isHelpRequest(
  subcommand: string | undefined,
  args: readonly string[],
): boolean {
  return (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help" ||
    args.includes("--help") ||
    args.includes("-h")
  );
}

function parseMonarchFlags(args: string[]) {
  try {
    return parseArgs({
      args,
      options: {
        json: { type: "boolean", default: false },
        snapshot: { type: "string" },
        out: { type: "string" },
        format: { type: "string" },
        decompress: { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        bucket: { type: "string" },
        endpoint: { type: "string" },
        profile: { type: "string" },
      },
      allowPositionals: true,
    });
  } catch (error) {
    console.error(
      `Error: ${error instanceof Error ? error.message : String(error)}`,
    );
    console.error("Run `toolkit monarch --help` for usage.");
    return null;
  }
}

type ParsedMonarchFlags = NonNullable<ReturnType<typeof parseMonarchFlags>>;

async function runDownload(parsed: ParsedMonarchFlags): Promise<number> {
  const formatParsed = FormatSchema.safeParse(parsed.values.format ?? "csv");
  if (!formatParsed.success) {
    console.error(
      `Error: invalid --format '${parsed.values.format ?? ""}' (expected csv, json, or all).`,
    );
    return MONARCH_EXIT_CODES.error;
  }
  return monarchDownloadCommand({
    json: parsed.values.json,
    bucket: parsed.values.bucket,
    endpoint: parsed.values.endpoint,
    profile: parsed.values.profile,
    snapshot: parsed.values.snapshot,
    out: parsed.values.out,
    format: formatParsed.data,
    decompress: parsed.values.decompress,
    force: parsed.values.force,
  });
}

async function dispatchSubcommand(
  subcommand: string,
  parsed: ParsedMonarchFlags,
): Promise<number> {
  const common = {
    json: parsed.values.json,
    bucket: parsed.values.bucket,
    endpoint: parsed.values.endpoint,
    profile: parsed.values.profile,
  };
  switch (subcommand) {
    case "status":
    case "latest":
      return monarchStatusCommand(common);
    case "ls":
    case "list":
      return monarchListCommand(common);
    case "download":
    case "dl":
      return runDownload(parsed);
    case "cat":
      return monarchCatCommand(parsed.positionals[0], {
        bucket: parsed.values.bucket,
        endpoint: parsed.values.endpoint,
        profile: parsed.values.profile,
        snapshot: parsed.values.snapshot,
      });
    default:
      console.error(`Error: unknown monarch subcommand '${subcommand}'.`);
      console.error("Run `toolkit monarch --help` for usage.");
      return MONARCH_EXIT_CODES.error;
  }
}

export async function handleMonarchCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (isHelpRequest(subcommand, args)) {
    console.log(MONARCH_HELP);
    return;
  }
  const parsed = parseMonarchFlags(args);
  if (parsed === null) {
    process.exitCode = MONARCH_EXIT_CODES.error;
    return;
  }
  process.exitCode = await dispatchSubcommand(subcommand ?? "", parsed);
}
