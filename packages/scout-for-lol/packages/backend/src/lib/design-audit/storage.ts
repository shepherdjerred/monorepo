import { createHash } from "node:crypto";
import path from "node:path";

const DATABASE_PREFIX = "scout_design_audit";
const DATABASE_NAME = /^scout_design_audit(?:_[a-f0-9]{16}_\d{1,5})?$/u;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Local audit boots on one Postgres server each own their fixture storage. */
export function designAuditDatabaseName(
  backendDirectory: string,
  backendPort: number,
): string {
  const worktree = createHash("sha256")
    .update(path.resolve(backendDirectory))
    .digest("hex")
    .slice(0, 16);
  return `${DATABASE_PREFIX}_${worktree}_${backendPort.toString()}`;
}

/** Accept the legacy name for explicitly provisioned local audit databases. */
export function designAuditDatabaseNameFromUrl(
  databaseUrl: string,
): string | undefined {
  if (!URL.canParse(databaseUrl)) return undefined;
  const parsed = new URL(databaseUrl);
  const name = parsed.pathname.slice(1);
  // The PostgreSQL client lets query parameters override the URL host.
  if (
    (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
    LOOPBACK_HOSTS.has(parsed.hostname) &&
    parsed.searchParams.size === 0 &&
    DATABASE_NAME.test(name)
  ) {
    return name;
  }
  return undefined;
}

export function designAuditLakeDirectory(
  backendDirectory: string,
  databaseUrl: string,
): string {
  const name = designAuditDatabaseNameFromUrl(databaseUrl);
  if (name === undefined) {
    throw new Error(
      "Design-audit fixtures require a dedicated loopback audit database",
    );
  }
  return path.join(backendDirectory, ".design-audit-report-lake", name);
}
