import path from "node:path";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { undeclaredReaderFilters } from "../undeclared-readers.ts";
import {
  checkToolCommands,
  toolchainHashes,
  verifyToolchain,
} from "./toolchain.ts";

const root = path.resolve(import.meta.dir, "../../..");
const toml = `[tools]
bun = "1"
node = "2"
python = "3"
gradle = "4"
chezmoi = "5"
"github:composer/composer" = { version = "6", asset_pattern = "composer.phar" }
"github:php/frankenphp" = { version = "7", rename_exe = "frankenphp" }
`;
const lock = `lockfile_version = 3
[tools]
node = [{ version = "2" }]
gradle = [{ version = "4" }]
chezmoi = [{ version = "5" }]
"github:composer/composer" = [{ version = "6" }]
"github:php/frankenphp" = [{ version = "7" }]
`;

function changedKeys(config: string, locks = lock) {
  const before = toolchainHashes(toml, lock);
  const after = toolchainHashes(config, locks);
  return Object.keys(after).filter((key) => before[key] !== after[key]);
}

describe("verify toolchain cache inputs", () => {
  test.each([
    ["4", "VERIFY_GRADLE_SHA256"],
    ["5", "VERIFY_CHEZMOI_SHA256"],
    ["6", "VERIFY_PHP_SHA256"],
    ["7", "VERIFY_PHP_SHA256"],
  ])("scopes version %s and its lock entry together", (version, key) => {
    const updated = lock.replace(version, "99");
    expect(changedKeys(toml.replace(version, "99"), updated)).toEqual([key]);
    expect(changedKeys(toml, updated)).toEqual([key]);
  });

  test.each([
    toml.replace('bun = "1"', 'bun = "8"'),
    toml.replace('node = "2"', 'node = "8"'),
    toml.replace('python = "3"', 'python = "8"'),
    toml.replace("gradle =", "gradle="),
    toml + 'newtool = "8"',
    toml + "[settings]\nexperimental = true",
    toml.replace("composer.phar", "other.phar"),
  ])("keeps shared, unknown and structural changes global", (config) => {
    expect(changedKeys(config)).toContain("VERIFY_SHARED_TOOLS_SHA256");
  });

  test("hashes shared tool artifacts and rejects missing scoped pins", () => {
    expect(changedKeys(toml, lock.replace("node =", "another ="))).toEqual([
      "VERIFY_SHARED_TOOLS_SHA256",
    ]);
    expect(() =>
      toolchainHashes(toml, lock.replace("gradle =", "different =")),
    ).toThrow(/gradle/u);
    expect(() =>
      toolchainHashes(toml.replace("chezmoi =", "other ="), lock),
    ).toThrow(/chezmoi/u);
  });

  test("keeps toolchain-only diffs in the full selection", () => {
    for (const file of [".mise.toml", "mise.lock"])
      expect(undeclaredReaderFilters([file])).toContain("--filter=*");
  });

  test("rejects unreviewed command and test manifest consumers", () => {
    for (const command of [
      "mise exec -- gradle test",
      '{"runner":"gradle"}',
      "composer install",
      "frankenphp php-cli",
      "chezmoi execute-template",
    ])
      expect(() => checkToolCommands("other", command)).toThrow(
        /scoped mise tool/u,
      );
  });

  test("uses an isolated config for each run and leaves standalone Turbo intact", async () => {
    const schema = z.looseObject({
      globalDependencies: z.array(z.string()),
      globalEnv: z.array(z.string()).optional(),
    });
    const original = schema.parse(
      Bun.JSONC.parse(await Bun.file(path.join(root, "turbo.json")).text()),
    );
    expect(original.globalDependencies).toContain(".mise.toml");
    let file: string;
    {
      await using first = await verifyToolchain(root);
      await using second = await verifyToolchain(root);
      expect(first.environment).toEqual(second.environment);
      expect(first.configArgument).not.toBe(second.configArgument);
      file = first.configArgument.slice("--root-turbo-json=".length);
      expect(await Bun.file(file).json()).toEqual({
        ...original,
        globalDependencies: original.globalDependencies.filter(
          (input) => input !== ".mise.toml",
        ),
        globalEnv: [
          ...(original.globalEnv ?? []),
          "VERIFY_SHARED_TOOLS_SHA256",
        ],
      });
    }
    expect(await Bun.file(file).exists()).toBe(false);
  });
});
