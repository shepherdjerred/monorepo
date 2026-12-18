import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const packageRoot = path.resolve(import.meta.dirname, "..");
const formattedSource = path.join(
  packageRoot,
  "tests/TaskNotes.Windows.App.Tests/TestWindow.xaml",
);

async function runGate(...extra: string[]) {
  const child = Bun.spawn(
    [process.execPath, "scripts/xaml-format.ts", "--check", ...extra],
    { cwd: packageRoot, stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { output: `${stdout}${stderr}`, exitCode };
}

describe("xaml-format gate", () => {
  let fixtures = "";
  let formattedDirectory = "";
  let misformattedDirectory = "";
  let emptyDirectory = "";

  beforeAll(async () => {
    fixtures = await mkdtemp(path.join(tmpdir(), "xaml-format-"));
    formattedDirectory = path.join(fixtures, "formatted");
    misformattedDirectory = path.join(fixtures, "misformatted");
    emptyDirectory = path.join(fixtures, "empty");
    const source = await readFile(formattedSource, "utf8");
    await Promise.all(
      [formattedDirectory, misformattedDirectory, emptyDirectory].map(
        (directory) => mkdir(directory),
      ),
    );
    await writeFile(path.join(formattedDirectory, "Good.xaml"), source);
    // Collapse the indentation XamlStyler enforces so the file no longer
    // matches its formatted form.
    await writeFile(
      path.join(misformattedDirectory, "Bad.xaml"),
      source.replaceAll(/^ +/gmu, ""),
    );
  });

  afterAll(async () => {
    await rm(fixtures, { recursive: true, force: true });
  });

  test("passes a file that is already formatted", async () => {
    const result = await runGate("--source-root", formattedDirectory);
    expect(result.exitCode).toBe(0);
  }, 120_000);

  test("fails a mis-formatted XAML file", async () => {
    const result = await runGate("--source-root", misformattedDirectory);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("0 of 1 files pass format check");
  }, 120_000);

  test("fails when no XAML files are found", async () => {
    const result = await runGate("--source-root", emptyDirectory);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("No handwritten TaskNotes Windows XAML");
  }, 120_000);

  test("rejects unknown arguments", async () => {
    const result = await runGate("--bogus");
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("Unknown XAML formatting arguments");
  }, 120_000);

  test("the real sources are formatted", async () => {
    const result = await runGate();
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("10 of 10 files pass format check");
  }, 120_000);
});
