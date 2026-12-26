import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { startVitest } from "vitest/node";
import { runDeadline } from "#e2e/harness/external/run-deadline.ts";

it("keeps finished results and fails a run cut short", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "run-deadline-"));
  const report = path.join(root, "junit.xml");
  const exitCode = process.exitCode;
  try {
    await Bun.write(
      path.join(root, "slow.test.ts"),
      `test("finished", () => {});
test("slow", () => new Promise((done) => setTimeout(done, 60_000)), 60_000);`,
    );
    const vitest = await startVitest([], {
      root,
      config: false,
      watch: false,
      globals: true,
      reporters: [["junit", { outputFile: report }], runDeadline(0.03)],
    });
    await vitest.close();
    expect(process.exitCode).toBe(124);
    const xml = await Bun.file(report).text();
    expect(xml).toMatch(/tests="2" failures="0"/u);
    expect(xml).toContain("<skipped/>");
  } finally {
    process.exitCode = exitCode;
    await rm(root, { recursive: true, force: true });
  }
});
