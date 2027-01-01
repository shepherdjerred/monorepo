import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runComposerTool } from "#scripts/php-toolchain.ts";

const packageRoot = path.resolve(import.meta.dirname, "..");
const read = async (file: string) =>
  Bun.file(path.join(packageRoot, file)).text();

it("gives PHPStan every XenForo stub file", async () => {
  const config = await read("phpstan.neon");
  const stubs = [...new Bun.Glob("stubs/**/*.php").scanSync(packageRoot)].map(
    (file) => file.replaceAll("\\", "/"),
  );
  expect(stubs.length).toBeGreaterThan(0);
  expect(stubs.filter((file) => !config.includes(`- ${file}\n`))).toEqual([]);
});

it("keeps PHPStan's files and the XenForo stubs out of the image", async () => {
  const dockerfile = await read("Dockerfile");
  const copy = dockerfile
    .replaceAll("\\\n", " ")
    .split("\n")
    .find((line) => line.endsWith(" packages/storm-forum /opt/storm-forum"));
  const excluded = [...(copy ?? "").matchAll(/--exclude=(\S+)/gu)].map(
    (match) => match[1],
  );
  expect(excluded).toEqual(
    expect.arrayContaining(["phpstan.neon", "phpstan-baseline.neon", "stubs"]),
  );
});

describe("PHPStan and PHP-CS-Fixer enforcement", () => {
  let scratch = "";

  beforeEach(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "storm-forum-php-fixture-"));
  });

  afterEach(async () => {
    if (scratch !== "") {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it("rejects seeded strictness, security, and type violations with phpstan.neon", async () => {
    const badFile = path.join(scratch, "bad.php");
    await Bun.write(
      badFile,
      [
        "<?php",
        "",
        "function badFixture(int $x, string $raw): string",
        "{",
        "    if (empty($raw)) {",
        "        return md5($raw);",
        "    }",
        "    $escaped = htmlspecialchars($raw);",
        "    $output = shell_exec('id');",
        "    switch ($x) {",
        "        case 1:",
        "            return $x;",
        "        default:",
        "            return $escaped . (string) $output;",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    const result = await runComposerTool(
      "phpstan",
      [
        "analyse",
        "--configuration=phpstan.neon",
        "--memory-limit=1G",
        "--no-progress",
        "--error-format=table",
        "--debug",
        badFile,
      ],
      { PHPSTAN_RESTART: "frankenphp" },
    );

    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toContain("ergebnis.declareStrictTypes");
    expect(result.stdout).toContain("empty.notAllowed");
    expect(result.stdout).toContain("disallowed.function");
    expect(result.stdout).toContain("md5()");
    expect(result.stdout).toContain("htmlspecialchars()");
    expect(result.stdout).toContain("shell_exec()");
    expect(result.stdout).toContain("ergebnis.noSwitch");
    expect(result.stdout).toContain("return.type");
  }, 30_000);

  it("accepts clean strict PHP under phpstan.neon", async () => {
    const goodFile = path.join(scratch, "good.php");
    await Bun.write(
      goodFile,
      [
        "<?php",
        "",
        "declare(strict_types=1);",
        "",
        "function goodFixture(int $x, string $raw): string",
        "{",
        "    $escaped = htmlspecialchars($raw, ENT_QUOTES, 'UTF-8');",
        "    return match ($x) {",
        "        1 => hash('sha256', $escaped),",
        "        default => $escaped,",
        "    };",
        "}",
        "",
      ].join("\n"),
    );

    const result = await runComposerTool(
      "phpstan",
      [
        "analyse",
        "--configuration=phpstan.neon",
        "--memory-limit=1G",
        "--no-progress",
        "--error-format=table",
        "--debug",
        goodFile,
      ],
      { PHPSTAN_RESTART: "frankenphp" },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("[OK] No errors");
  }, 30_000);

  it("rejects unformatted PHP and unused imports with .php-cs-fixer.dist.php", async () => {
    const unformattedFile = path.join(scratch, "unformatted.php");
    await Bun.write(
      unformattedFile,
      [
        "<?php",
        "declare(strict_types=1);",
        "use DateTimeImmutable;",
        "function poorlyFormatted(int $x):int{return $x+1;}",
        "",
      ].join("\n"),
    );

    const result = await runComposerTool("php-cs-fixer", [
      "check",
      "--diff",
      "--sequential",
      "--show-progress=none",
      "--config=.php-cs-fixer.dist.php",
      unformattedFile,
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toContain("-use DateTimeImmutable;");
  }, 30_000);
});
