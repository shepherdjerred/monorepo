import { startTestPostgres } from "#testing/postgres.ts";

export default async function setup() {
  const cluster = await startTestPostgres();
  Bun.env["SCYTHE_TEST_ADMIN_URL"] = cluster.adminUrl;
  return cluster.stop;
}
