import { SQL } from "bun";
import { PrismaClient } from "#prisma/client.ts";
import { createDatabaseAdapter } from "#src/db.ts";
import { importScoutHistory, inspectScoutHistory } from "./scout-import.ts";
import { readScoutHistory } from "./scout-source.ts";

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
  if (
    (environment !== "beta" && environment !== "prod") ||
    rest.length > 0 ||
    (mode === "inspect"
      ? digest !== undefined
      : mode !== "rehearse" ||
        digest === undefined ||
        !/^[a-f0-9]{64}$/u.test(digest))
  ) {
    throw new Error(
      "Usage: migrate:scout inspect beta|prod, or migrate:scout rehearse beta|prod <digest>",
    );
  }
  const sourceUrl = databaseUrl("SCOUT_DATABASE_URL");
  const source = new SQL(sourceUrl, { max: 1 });
  try {
    const snapshot = await readScoutHistory(source, environment);
    if (mode === "inspect") return inspectScoutHistory(snapshot);
    const targetUrl = databaseUrl("DATABASE_URL");
    // Rehearsal destinations use a dedicated database name to guard live inboxes.
    if (new URL(targetUrl).pathname !== "/scout_support_rehearsal") {
      throw new Error("Rehearsal requires a scout_support_rehearsal database");
    }
    const target = new PrismaClient({
      adapter: createDatabaseAdapter(targetUrl),
    });
    try {
      if (digest === undefined)
        throw new Error("An inspected digest is required");
      return await importScoutHistory(target, snapshot, digest);
    } finally {
      await target.$disconnect();
    }
  } finally {
    await source.close();
  }
}

if (import.meta.main) {
  try {
    process.stdout.write(`${JSON.stringify(await run())}\n`);
  } catch {
    // Driver and validation errors can contain connection details or source rows.
    console.error(
      "Scout migration stopped. Check the mode, loopback connections, source data and inspected digest.",
    );
    process.exitCode = 1;
  }
}
