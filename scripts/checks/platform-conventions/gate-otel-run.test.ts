import path from "node:path";
import { expect, test } from "vitest";
import { runOtelGate } from "./gate-otel.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

test("passes the live repository OTel gate", async () => {
  const report = await runOtelGate(REPO_ROOT);
  expect(report.violations).toEqual([]);
  expect(report.staleAllowlist).toEqual([]);
  expect(report.ok).toBe(true);
  expect(report.id).toBe("otel");
}, 60_000);
