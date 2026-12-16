import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { z } from "zod";

const Reading = z.object({
  iso: z.string(),
  now: z.number(),
  parsed: z.string(),
  utc: z.number(),
});

const run = promisify(execFile);
const PRELOAD = path.join(import.meta.dirname, "design-audit-clock.ts");

async function runWithClock(
  environment: Record<string, string>,
): Promise<{ stdout: string; exitCode: number }> {
  try {
    const { stdout } = await run(
      "bun",
      [
        "--preload",
        PRELOAD,
        "-e",
        "console.log(JSON.stringify({ iso: new Date().toISOString(), now: Date.now(), parsed: new Date('2026-01-02T03:04:05Z').toISOString(), utc: Date.UTC(2026, 0, 2) }))",
      ],
      { env: { PATH: process.env["PATH"] ?? "", ...environment } },
    );
    return { stdout, exitCode: 0 };
  } catch {
    return { stdout: "", exitCode: 1 };
  }
}

test("starts the clock at the pinned instant for the audit boot", async () => {
  const { stdout, exitCode } = await runWithClock({
    SCOUT_DESIGN_AUDIT_LOCAL_BOOT: "true",
    SCOUT_DESIGN_AUDIT_NOW: "2026-11-03T17:41:59.000Z",
  });
  expect(exitCode).toBe(0);
  const reading = Reading.parse(JSON.parse(stdout));
  expect(reading.iso.startsWith("2026-11-03T17:4")).toBe(true);
  expect(
    Math.abs(reading.now - Date.parse("2026-11-03T17:41:59Z")),
  ).toBeLessThan(60_000);
  // Constructing from a value and the static helpers are untouched.
  expect(reading.parsed).toBe("2026-01-02T03:04:05.000Z");
  expect(reading.utc).toBe(Date.UTC(2026, 0, 2));
});

test("leaves the clock alone outside the audit boot", async () => {
  const { stdout } = await runWithClock({
    SCOUT_DESIGN_AUDIT_NOW: "2026-11-03T17:41:59.000Z",
  });
  const reading = Reading.parse(JSON.parse(stdout));
  expect(Math.abs(reading.now - Date.now())).toBeLessThan(60_000);
});

test("rejects a pinned value that is not a time", async () => {
  const { exitCode } = await runWithClock({
    SCOUT_DESIGN_AUDIT_LOCAL_BOOT: "true",
    SCOUT_DESIGN_AUDIT_NOW: "yesterday",
  });
  expect(exitCode).not.toBe(0);
});
