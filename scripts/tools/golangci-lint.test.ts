import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const GOLANGCI_CONFIG = path.join(REPO_ROOT, ".golangci.yml");

type ExecResult = {
  readonly exitCode: number | null;
  readonly output: string;
};

function runGolangci(args: readonly string[], cwd: string): ExecResult {
  const proc = Bun.spawnSync(["golangci-lint", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdout = new TextDecoder().decode(proc.stdout);
  const stderr = new TextDecoder().decode(proc.stderr);
  return {
    exitCode: proc.exitCode,
    output: `${stdout}\n${stderr}`.trim(),
  };
}

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "golangci-lint-fixture-"));
  await Bun.write(
    path.join(scratch, "go.mod"),
    "module example.com/golangci-fixture\n\ngo 1.27.5\n",
  );
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("root .golangci.yml enforcement", () => {
  test("rejects seeded errcheck, govet shadow, errorlint, and forbidigo violations", async () => {
    await Bun.write(
      path.join(scratch, "bad.go"),
      [
        "package fixture",
        "",
        "import (",
        '\t"errors"',
        '\t"fmt"',
        '\t"io"',
        ")",
        "",
        "// Bad intentionally violates multiple root .golangci.yml rules.",
        "func Bad(c io.Closer, fail bool) error {",
        '\terr := errors.New("outer")',
        "\tif fail {",
        "\t\tif err := c.Close(); err != nil {",
        '\t\t\treturn fmt.Errorf("close failed: %v", err)',
        "\t\t}",
        '\t\tpanic("unreachable")',
        "\t}",
        "\tc.Close()",
        "\treturn err",
        "}",
        "",
      ].join("\n"),
    );

    const result = runGolangci(
      ["run", "--allow-parallel-runners", "--config", GOLANGCI_CONFIG],
      scratch,
    );

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("errcheck");
    expect(result.output).toContain("govet");
    expect(result.output).toContain("shadow");
    expect(result.output).toContain("errorlint");
    expect(result.output).toContain("forbidigo");
  });

  test("rejects unformatted Go code via golangci-lint fmt --diff", async () => {
    const unformatted = path.join(scratch, "unformatted.go");
    await Bun.write(
      unformatted,
      "package fixture\nfunc   Unformatted(  )   {}\n",
    );

    const result = runGolangci(
      ["fmt", "--config", GOLANGCI_CONFIG, "--diff", unformatted],
      scratch,
    );

    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("func Unformatted()");
  });

  test("passes a clean Go package", async () => {
    await Bun.write(
      path.join(scratch, "good.go"),
      [
        "// Package fixture verifies root golangci-lint configuration.",
        "package fixture",
        "",
        "import (",
        '\t"fmt"',
        '\t"io"',
        ")",
        "",
        "// CloseQuietly closes c and wraps any close error.",
        "func CloseQuietly(c io.Closer) error {",
        "\tif err := c.Close(); err != nil {",
        '\t\treturn fmt.Errorf("close resource: %w", err)',
        "\t}",
        "\treturn nil",
        "}",
        "",
      ].join("\n"),
    );

    const result = runGolangci(
      ["run", "--allow-parallel-runners", "--config", GOLANGCI_CONFIG],
      scratch,
    );

    expect(result.exitCode).toBe(0);
  });
});
