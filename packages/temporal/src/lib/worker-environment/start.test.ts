import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";

const START = new URL("start.ts", import.meta.url).href;
const GUARD = new URL("guard.ts", import.meta.url).href;

/**
 * Preloaded, so that the real start.ts passes or refuses on any machine. It
 * only replaces the answer of the child process that the check starts, and
 * prints when that happens. Outside Linux the check does nothing, so a refusal
 * needs a process that says it runs there. It then already fails when it loads
 * the Linux C library.
 */
const FAKE_CHECK = `
  const refuse = Bun.env["CHECK_RESULT"] === "refuse";
  if (refuse) Object.defineProperty(process, "platform", { value: "linux" });
  const { spawnSync } = Bun;
  Object.defineProperty(Bun, "spawnSync", {
    value: () => {
      process.stdout.write("checked\\n");
      return spawnSync(["echo", refuse ? "" : "ready"], { windowsHide: true });
    },
  });
`;

const FILES = {
  "fake-check.ts": FAKE_CHECK,
  // Stands for any module that the worker imports after start.ts.
  "later-import.ts": `process.stdout.write("later import\\n");`,
  "worker-entry.ts": `
    import ${JSON.stringify(START)};
    import "./later-import.ts";
    process.stdout.write("entry\\n");
  `,
  // In its own process, because on Linux the check changes the one it runs in.
  "check-result.ts": `
    import { keepEnvironmentPrivate } from ${JSON.stringify(GUARD)};
    const result = keepEnvironmentPrivate("promotion", "prod");
    process.stdout.write("returned " + String(result) + "\\n");
  `,
};

let directory = "";

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "worker-start-"));
  for (const [name, source] of Object.entries(FILES)) {
    await Bun.write(path.join(directory, name), source);
  }
});

afterAll(async () => {
  await rm(directory, { recursive: true });
});

/** Runs source files directly, as the worker image does. */
async function start(entry: keyof typeof FILES, result: "pass" | "refuse") {
  const child = Bun.spawn(
    [
      process.execPath,
      "--preload",
      path.join(directory, "fake-check.ts"),
      path.join(directory, entry),
    ],
    {
      env: {
        PATH: Bun.env["PATH"],
        CHECK_RESULT: result,
        TEMPORAL_WORKER_ROLE: "promotion",
        TEMPORAL_NAMESPACE: "prod",
      },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { lines: stdout.trim().split("\n"), stderr, exitCode };
}

test("the worker imports the start check before anything else", async () => {
  const worker = await Bun.file(
    fileURLToPath(new URL("../../worker.ts", import.meta.url)),
  ).text();
  const [first] = new Bun.Transpiler({ loader: "ts" }).scanImports(worker);
  expect(first?.path).toBe("./lib/worker-environment/start.ts");
});

test("the check returns no promise", async () => {
  const { lines, stderr } = await start("check-result.ts", "pass");
  expect(lines.at(-1), stderr).toBe("returned undefined");
}, 20_000);

test("a refused check stops the process before the next import runs", async () => {
  const { lines, stderr, exitCode } = await start("worker-entry.ts", "refuse");
  expect(exitCode).not.toBe(0);
  expect(stderr).toMatch(/Could not check that|libc\.so\.6/u);
  expect(lines).not.toContain("later import");
  expect(lines).not.toContain("entry");
}, 20_000);

test("the next import runs after a check that passes", async () => {
  const { lines, stderr, exitCode } = await start("worker-entry.ts", "pass");
  expect(exitCode, stderr).toBe(0);
  expect(lines).toEqual([
    // Only Linux has a check to run.
    ...(process.platform === "linux" ? ["checked"] : []),
    "later import",
    "entry",
  ]);
}, 20_000);
