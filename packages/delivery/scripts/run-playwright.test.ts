import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { reportPath, runPair } from "./run-playwright.ts";

async function reports() {
  const directory = await mkdtemp(path.join(tmpdir(), "delivery-browser-"));
  return {
    directory,
    [Symbol.asyncDispose]: () =>
      rm(directory, { recursive: true, force: true }),
  };
}

test("both harnesses start before either finishes and write separate JUnit reports", async () => {
  await using temp = await reports();
  const started = new Set<string>();
  const ready = Promise.withResolvers<undefined>();
  await runPair(temp.directory, async (harness) => {
    started.add(harness);
    if (started.size === 2) ready.resolve(undefined);
    await ready.promise;
    await writeFile(reportPath(harness, temp.directory), "<testsuites/>");
    return 0;
  });
  expect(path.basename(reportPath("release"))).toBe("playwright.xml");
  expect(path.basename(reportPath("model"))).toBe("playwright-shard-model.xml");
});

test("a failed launch or test does not hide the other failure", async () => {
  await using temp = await reports();
  await expect(
    runPair(temp.directory, (harness) => {
      if (harness === "release") throw new Error("cannot launch");
      return Promise.resolve(7);
    }),
  ).rejects.toMatchObject({
    errors: [
      new Error("cannot launch"),
      new Error("model Playwright exited 7"),
    ],
  });
});

test("a stale or empty report fails even when both children exit successfully", async () => {
  await using temp = await reports();
  const release = reportPath("release", temp.directory);
  const model = reportPath("model", temp.directory);
  await writeFile(release, "<testsuites/>");
  await expect(
    runPair(temp.directory, async (harness) => {
      if (harness === "model") await writeFile(model, "");
      return 0;
    }),
  ).rejects.toMatchObject({
    errors: [release, model].map(
      (file) => new Error(`Missing or empty Playwright report: ${file}`),
    ),
  });
});
