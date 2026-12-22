import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { CommandExecResult, CommandRunner } from "#lib/tend/types.ts";

export type SharedPostgresDatabaseRow = {
  readonly name: string;
  readonly comment: string | null;
  readonly connections: number;
  readonly pgVersionMtimeMs?: number | undefined;
};

export type SharedPostgresAdapter = {
  readonly listDatabases: () => Promise<readonly SharedPostgresDatabaseRow[]>;
  readonly dropDatabase: (databaseName: string) => Promise<void>;
};

const PsqlDbRowSchema = z.array(
  z.looseObject({
    name: z.string(),
    comment: z.string().nullable(),
    connections: z.number().int().nonnegative(),
    mtimeEpoch: z.number().nullable().optional(),
  }),
);

export class PsqlUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PsqlUnavailableError";
  }
}

function isPsqlMissingOrUnconfigured(res: CommandExecResult): boolean {
  const stderr = res.stderr.toLowerCase();
  return (
    res.exitCode === 127 ||
    stderr.includes("no version is set for shim: psql") ||
    stderr.includes("enoent") ||
    stderr.includes("executable not found")
  );
}

async function findInstalledMisePsqlBinary(
  homeDir: string,
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<string | null> {
  const binaryName = platform === "win32" ? "psql.exe" : "psql";
  const miseInstallsDir =
    platform === "win32"
      ? path.join(
          env["LOCALAPPDATA"] ?? path.join(homeDir, "AppData", "Local"),
          "mise",
          "installs",
        )
      : path.join(homeDir, ".local", "share", "mise", "installs");
  for (const toolDirName of [
    "github-theseus-rs-postgresql-binaries",
    "postgres",
    "postgresql",
  ]) {
    const toolDir = path.join(miseInstallsDir, toolDirName);
    let versions: string[];
    try {
      const entries = await readdir(toolDir);
      versions = entries.sort((a, b) => b.localeCompare(a));
    } catch {
      continue;
    }
    for (const version of versions) {
      const candidate = path.join(toolDir, version, "bin", binaryName);
      if (await Bun.file(candidate).exists()) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Resolve `psql` through the monorepo's `mise` config (or installed mise
 * tool directories) when the bare `psql` shim fails outside a project
 * directory (AI-944).
 */
export async function resolveMisePsqlExecutable(
  runner: CommandRunner,
  options: {
    readonly homeDir?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly candidateCwds?: readonly string[] | undefined;
  } = {},
): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? Bun.env["HOME"] ?? os.homedir();
  const candidateCwds = options.candidateCwds ?? [
    process.cwd(),
    path.join(homeDir, "git", "monorepo"),
    path.join(homeDir, "Git", "monorepo"),
  ];
  const seen = new Set<string>();
  for (const cwd of candidateCwds) {
    if (cwd.length === 0 || seen.has(cwd)) {
      continue;
    }
    seen.add(cwd);
    const whichRes = await runner(["mise", "which", "psql"], {
      cwd,
      timeoutMs: 3000,
    });
    const resolved = whichRes.stdout.trim();
    if (whichRes.exitCode === 0 && resolved.length > 0) {
      return resolved;
    }
  }
  return findInstalledMisePsqlBinary(homeDir, platform, options.env);
}

function psqlFailureDetail(
  fallback: CommandExecResult,
  previous: CommandExecResult | undefined,
): string {
  const primary = fallback.stderr.trim();
  if (primary.length > 0) {
    return primary;
  }
  const secondary = previous?.stderr.trim() ?? "";
  return secondary.length > 0 ? secondary : "psql query failed";
}

export function createPsqlSharedAdapter(
  port: number,
  runner: CommandRunner,
  options: {
    readonly homeDir?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  } = {},
): SharedPostgresAdapter {
  const querySql =
    "SELECT coalesce(json_agg(json_build_object(" +
    "'name', d.datname, " +
    "'comment', shobj_description(d.oid, 'pg_database'), " +
    "'connections', (SELECT count(*)::int FROM pg_stat_activity a WHERE a.datid = d.oid), " +
    "'mtimeEpoch', extract(epoch FROM (pg_stat_file('base/' || d.oid::text || '/PG_VERSION', true)).modification)" +
    ")), '[]') FROM pg_database d WHERE d.datname NOT IN ('postgres', 'template0', 'template1')";

  let resolvedPsqlBin = "psql";
  let attemptedMiseResolve = false;

  async function execPsql(args: readonly string[]): Promise<CommandExecResult> {
    const first = await runner([resolvedPsqlBin, ...args], { timeoutMs: 4000 });
    if (
      attemptedMiseResolve ||
      first.exitCode === 0 ||
      !isPsqlMissingOrUnconfigured(first)
    ) {
      return first;
    }
    attemptedMiseResolve = true;
    const resolved = await resolveMisePsqlExecutable(runner, options);
    if (resolved !== null && resolved !== resolvedPsqlBin) {
      resolvedPsqlBin = resolved;
      return runner([resolvedPsqlBin, ...args], { timeoutMs: 4000 });
    }
    return first;
  }

  async function runPsql(sql: string): Promise<string> {
    const urls = [
      `postgres://scout@127.0.0.1:${String(port)}/postgres`,
      `postgres://postgres@127.0.0.1:${String(port)}/postgres`,
    ];
    let lastRes: CommandExecResult | undefined;
    for (const url of urls) {
      const res = await execPsql([
        "--no-psqlrc",
        "-X",
        "-A",
        "-t",
        "--dbname",
        url,
        "-c",
        sql,
      ]);
      lastRes = res;
      if (res.exitCode === 0) {
        return res.stdout.trim();
      }
      if (attemptedMiseResolve && isPsqlMissingOrUnconfigured(res)) {
        throw new PsqlUnavailableError(
          res.stderr.trim() || "psql is not available on this host",
        );
      }
    }
    const fallback = await execPsql([
      "--no-psqlrc",
      "-X",
      "-A",
      "-t",
      "-h",
      "127.0.0.1",
      "-p",
      String(port),
      "-d",
      "postgres",
      "-c",
      sql,
    ]);
    if (fallback.exitCode !== 0) {
      const detail = psqlFailureDetail(fallback, lastRes);
      if (isPsqlMissingOrUnconfigured(fallback)) {
        throw new PsqlUnavailableError(detail);
      }
      throw new Error(detail);
    }
    return fallback.stdout.trim();
  }

  return {
    async listDatabases(): Promise<readonly SharedPostgresDatabaseRow[]> {
      const raw = await runPsql(querySql);
      if (raw.length === 0) {
        return [];
      }
      const parsed = PsqlDbRowSchema.parse(JSON.parse(raw));
      return parsed.map((row) => ({
        name: row.name,
        comment: row.comment,
        connections: row.connections,
        ...(row.mtimeEpoch === null || row.mtimeEpoch === undefined
          ? {}
          : { pgVersionMtimeMs: row.mtimeEpoch * 1000 }),
      }));
    },
    async dropDatabase(databaseName: string): Promise<void> {
      if (!/^[\w-]+$/u.test(databaseName)) {
        throw new Error(`Refusing unsafe database identifier: ${databaseName}`);
      }
      if (databaseName.includes("_template_")) {
        await runPsql(
          `ALTER DATABASE "${databaseName}" WITH IS_TEMPLATE = FALSE`,
        );
      }
      await runPsql(`DROP DATABASE "${databaseName}"`);
    },
  };
}

export function postmasterBinExecutable(
  args: string | undefined,
  binary: string,
): string {
  if (args === undefined) {
    return binary;
  }
  const firstToken = args.trim().split(/\s+/u)[0] ?? "";
  return firstToken.startsWith("/") && firstToken.endsWith("/postgres")
    ? path.join(path.dirname(firstToken), binary)
    : binary;
}

function collectProbeUsers(): string[] {
  const users = new Set<string>();
  try {
    const username = os.userInfo().username;
    if (username.length > 0) {
      users.add(username);
    }
  } catch {
    // Ignore unavailable OS user info.
  }
  for (const role of ["media", "tracker", "delivery", "postgres", "scout"]) {
    users.add(role);
  }
  return [...users];
}

export async function probeClusterClientConnections(
  port: number | undefined,
  psqlBin: string,
  runner: CommandRunner,
): Promise<number | null> {
  if (port === undefined) {
    return 0;
  }
  const sql =
    "SELECT count(*)::int FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = 'client backend'";
  for (const user of collectProbeUsers()) {
    const res = await runner(
      [
        psqlBin,
        "--no-psqlrc",
        "-X",
        "-A",
        "-t",
        "-h",
        "127.0.0.1",
        "-p",
        String(port),
        "-U",
        user,
        "-d",
        "postgres",
        "-c",
        sql,
      ],
      { timeoutMs: 2000 },
    );
    const trimmed = res.stdout.trim();
    if (res.exitCode === 0 && /^\d+$/u.test(trimmed)) {
      return Number(trimmed);
    }
  }
  return null;
}
