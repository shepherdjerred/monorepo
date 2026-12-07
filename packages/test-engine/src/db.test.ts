import { expect, test } from "vitest";
import { createDatabaseAdapter } from "./db.ts";

test("builds a PostgreSQL driver adapter without connecting", () => {
  const adapter = createDatabaseAdapter("postgres://postgres@127.0.0.1:1/x");
  expect(adapter.provider).toBe("postgres");
});
