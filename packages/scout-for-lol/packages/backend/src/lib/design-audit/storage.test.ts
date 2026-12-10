import path from "node:path";
import { expect, test } from "vitest";
import {
  designAuditDatabaseName,
  designAuditDatabaseNameFromUrl,
  designAuditLakeDirectory,
} from "#src/lib/design-audit/storage.ts";

test("worktrees and backend ports get separate fixture storage", () => {
  const firstDirectory = path.resolve("first-worktree", "backend");
  const secondDirectory = path.resolve("second-worktree", "backend");
  const first = designAuditDatabaseName(firstDirectory, 3000);
  const names = [
    first,
    designAuditDatabaseName(secondDirectory, 3000),
    designAuditDatabaseName(firstDirectory, 3001),
  ];
  expect(new Set(names).size).toBe(names.length);
  expect(designAuditDatabaseName(path.join(firstDirectory, "."), 3000)).toBe(
    first,
  );
  for (const name of names) {
    const databaseUrl = `postgres://scout@127.0.0.1:5472/${name}`;
    expect(designAuditDatabaseNameFromUrl(databaseUrl)).toBe(name);
    expect(designAuditLakeDirectory(firstDirectory, databaseUrl)).toBe(
      path.join(firstDirectory, ".design-audit-report-lake", name),
    );
  }
});

test("the audit target excludes remote, ordinary, and malformed databases", () => {
  expect(
    designAuditDatabaseNameFromUrl("postgresql://localhost/scout_design_audit"),
  ).toBe("scout_design_audit");
  for (const url of [
    "postgres://remote.example/scout_design_audit",
    "postgres://localhost/scout_design_audit?host=remote.example",
    "postgres://localhost/scout_dev_3000",
    "postgres://localhost/scout_design_audit/other",
    "https://localhost/scout_design_audit",
    "invalid",
  ]) {
    expect(designAuditDatabaseNameFromUrl(url)).toBeUndefined();
    expect(() => designAuditLakeDirectory("backend", url)).toThrow(
      "dedicated loopback audit database",
    );
  }
});
