import { defineConfig } from "prisma/config";
import { access, constants } from "node:fs/promises";
import path from "node:path";

// The default matches Scout's durable local dev server managed by
// scripts/ensure-dev-postgres.ts (port 5472, SCOUT_PG_PORT to override) and
// the scout_dev_3000 database dev-web.ts creates for the default backend port.
const devPort = process.env["SCOUT_PG_PORT"] ?? "5472";

async function migrationDatabaseUrl(databaseUrl: string): Promise<string> {
  const url = new URL(databaseUrl);
  if (url.searchParams.get("sslmode") !== "verify-full") return databaseUrl;

  // Prisma Migrate's native PostgreSQL engine uses sslaccept for certificate
  // and hostname checks. OpenSSL loads every root in the mounted bundle.
  const caFile = url.searchParams.get("sslrootcert");
  if (caFile === null || caFile === "" || process.platform !== "linux") {
    throw new Error(
      "Scout Prisma migrations with verify-full need a CA bundle on Linux",
    );
  }
  await access(caFile, constants.R_OK);
  process.env["SSL_CERT_FILE"] = caFile;
  process.env["SSL_CERT_DIR"] = path.dirname(caFile);
  url.searchParams.delete("sslrootcert");
  url.searchParams.delete("sslcert");
  url.searchParams.set("sslmode", "require");
  url.searchParams.set("sslaccept", "strict");
  return url.toString();
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url: await migrationDatabaseUrl(
      process.env["DATABASE_URL"] ??
        `postgres://scout@127.0.0.1:${devPort}/scout_dev_3000`,
    ),
  },
});
