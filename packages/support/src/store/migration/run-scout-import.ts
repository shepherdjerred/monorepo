import { SQL } from "bun";
import { PrismaClient } from "#prisma/client.ts";
import { createDatabaseAdapter } from "#src/db.ts";
import { importScoutHistory, inspectScoutHistory } from "./scout-import.ts";
import { readScoutHistory, withFrozenScoutHistory } from "./scout-source.ts";

function databaseUrl(name: "SCOUT_DATABASE_URL" | "DATABASE_URL"): string {
  const value = Bun.env[name];
  if (value === undefined) throw new Error(`${name} is required`);
  const url = new URL(value);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  ) {
    throw new Error(`${name} must point to a loopback PostgreSQL endpoint`);
  }
  return value;
}

async function run() {
  const [mode, environment, digest, ...rest] = Bun.argv.slice(2);
  if ((environment !== "beta" && environment !== "prod") || rest.length > 0)
    throw new Error("Expected one Scout environment");
  if (mode === "inspect" && digest === undefined) {
    const source = new SQL(databaseUrl("SCOUT_DATABASE_URL"), { max: 1 });
    try {
      return inspectScoutHistory(await readScoutHistory(source, environment));
    } finally {
      await source.close();
    }
  }
  if (
    digest === undefined ||
    (mode !== "rehearse" && mode !== "apply-frozen") ||
    !/^[a-f0-9]{64}$/u.test(digest)
  )
    throw new Error(
      "Expected inspect, rehearse with a digest, or apply-frozen with a digest",
    );
  const targetUrl = databaseUrl("DATABASE_URL");
  const targetName =
    mode === "rehearse" ? "/scout_support_rehearsal" : "/support_db";
  if (new URL(targetUrl).pathname !== targetName)
    throw new Error("Scout import is pointed at the wrong target database");
  const sourceUrl = databaseUrl("SCOUT_DATABASE_URL");
  if (mode === "apply-frozen" && new URL(sourceUrl).pathname !== "/scout")
    throw new Error("A frozen import requires the Scout database");
  const source = new SQL(sourceUrl, { max: 1 });
  const target = new PrismaClient({
    adapter: createDatabaseAdapter(targetUrl),
  });
  try {
    if (mode === "apply-frozen")
      return await withFrozenScoutHistory(source, environment, (snapshot) =>
        importScoutHistory(target, snapshot, digest),
      );
    return await importScoutHistory(
      target,
      await readScoutHistory(source, environment),
      digest,
    );
  } finally {
    await Promise.all([target.$disconnect(), source.close()]);
  }
}

if (import.meta.main) {
  try {
    process.stdout.write(`${JSON.stringify(await run())}\n`);
  } catch {
    // Driver and validation errors can contain connection details or source rows.
    console.error(
      "Scout migration stopped. Use inspect <beta|prod>, rehearse <beta|prod> <digest>, or apply-frozen <beta|prod> <digest>. Check the loopback connections, source freeze and inspected digest.",
    );
    process.exitCode = 1;
  }
}
