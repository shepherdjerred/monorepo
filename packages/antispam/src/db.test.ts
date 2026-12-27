import { expect, test } from "vitest";
import { createDatabaseAdapter, createPrismaClient } from "./db.ts";

test("builds a PostgreSQL driver adapter without connecting", () => {
  const adapter = createDatabaseAdapter("postgres://postgres@127.0.0.1:1/x");
  expect(adapter.provider).toBe("postgres");
});

test("builds a PrismaClient configured with the adapter without connecting", () => {
  const client = createPrismaClient("postgres://postgres@127.0.0.1:1/x");
  expect(client).toBeDefined();
});
