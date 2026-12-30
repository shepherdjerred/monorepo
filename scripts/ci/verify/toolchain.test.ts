import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pageDateEnvironment } from "./page-dates.ts";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { undeclaredReaderFilters } from "../undeclared-readers.ts";
import {
  checkToolCommands,
  prismaEngineDigest,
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

test("only a matching checkout can supply documentation cache inputs", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "doc-input-"));
  try {
    const run = (...args: string[]) => {
      const result = Bun.spawnSync(["git", ...args], {
        cwd: directory,
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      if (result.exitCode !== 0) {
        throw new Error(
          `git ${args.join(" ")} failed: ${result.stderr.toString("utf8")}`,
        );
      }
      return result.stdout.toString("utf8").trim();
    };
    run("init", "--quiet", "--template=");
    run(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "source",
    );
    const head = run("rev-parse", "HEAD");
    const pathName = path.join(directory, ".git", "ci-page-dates.json");
    expect(await pageDateEnvironment(directory, head)).toEqual({});
    const wiki = { "src/content/docs/notes.md": 123_000 };
    const input = { version: 1, commit: head, wiki, scout: {} };
    await Bun.write(pathName, JSON.stringify(input));
    expect(await pageDateEnvironment(directory, head)).toEqual({
      WIKI_PAGE_DATES: JSON.stringify(wiki),
      SCOUT_PAGE_DATES: "{}",
    });
    const other = "b".repeat(40);
    await expect(pageDateEnvironment(directory, other)).rejects.toThrow(
      /differ/u,
    );
    await Bun.write(pathName, JSON.stringify({ ...input, commit: other }));
    await expect(pageDateEnvironment(directory, other)).rejects.toThrow(
      /differ/u,
    );
    await Bun.write(pathName, JSON.stringify({ ...input, scout: { bad: 42 } }));
    await expect(pageDateEnvironment(directory, head)).rejects.toThrow(
      z.ZodError,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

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

  test("a lockfile-only change selects Prisma setup and the toolchain tests", () => {
    expect(undeclaredReaderFilters(["bun.lock"])).toEqual(
      expect.arrayContaining([
        "--filter=@shepherdjerred/script-kit",
        "--filter=@shepherdjerred/root-scripts",
      ]),
    );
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
    expect(() =>
      checkToolCommands(".", "bun scripts/checks/chezmoi-templates/index.ts"),
    ).not.toThrow();
    expect(() => checkToolCommands(".", "gradle test")).toThrow(
      /scoped mise tool/u,
    );
  });

  test("uses an isolated config for each run and leaves standalone Turbo intact", async () => {
    const engine = "@shepherdjerred/script-kit#ensure-prisma-engines";
    const schema = z.looseObject({
      globalDependencies: z.array(z.string()),
      globalEnv: z.array(z.string()).optional(),
      tasks: z.looseObject({ [engine]: z.unknown() }),
    });
    const original = schema.parse(
      Bun.JSONC.parse(await Bun.file(path.join(root, "turbo.json")).text()),
    );
    expect(original.globalDependencies).toContain(".mise.toml");
    expect(original.tasks[engine]).toEqual({
      cache: false,
      inputs: ["$TURBO_ROOT$/bun.lock", "src/ensure-prisma-engines.ts"],
    });
    let file: string;
    {
      await using first = await verifyToolchain(root);
      await using second = await verifyToolchain(root);
      expect(first.environment).toEqual(second.environment);
      expect(first.environment["VERIFY_PRISMA_ENGINES_SHA256"]).toEqual(
        prismaEngineDigest(await Bun.file(path.join(root, "bun.lock")).text()),
      );
      expect(first.configArgument).not.toBe(second.configArgument);
      file = first.configArgument.slice("--root-turbo-json=".length);
      expect(await Bun.file(file).json()).toEqual({
        ...original,
        tasks: {
          ...original.tasks,
          [engine]: {
            cache: false,
            inputs: ["src/ensure-prisma-engines.ts"],
            env: ["VERIFY_PRISMA_ENGINES_SHA256"],
          },
        },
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

describe("Prisma setup resolution", () => {
  const engineLock = JSON.stringify({
    lockfileVersion: 2,
    workspaces: {},
    packages: {
      "@prisma/engines": ["@prisma/engines@7", "", {}, "sha512-top"],
      "@prisma/fetch-engine": [
        "@prisma/fetch-engine@7",
        "",
        {
          dependencies: { "@prisma/get-platform": "7" },
        },
        "sha512-fetch",
      ],
      "@prisma/get-platform": [
        "@prisma/get-platform@7",
        "",
        {},
        "sha512-platform",
      ],
      "cli/@prisma/engines": [
        "@prisma/engines@6",
        "",
        {
          dependencies: { "@prisma/engines-version": "6" },
        },
        "sha512-nested",
      ],
      "cli/@prisma/engines-version": [
        "@prisma/engines-version@6",
        "",
        {},
        "sha512-version",
      ],
      "cli/@prisma/engines/@prisma/fetch-engine": [
        "@prisma/fetch-engine@6",
        "",
        {},
        "sha512-local",
      ],
      nodemailer: ["nodemailer@11.4.0", "", {}, "sha512-mail"],
    },
  });
  const original = prismaEngineDigest(engineLock);

  test("comments and trailing commas do not affect the engine key", () => {
    const annotated = engineLock
      .replace("{", "{\n// generated by Bun\n")
      .replace('"sha512-fetch"]', '"sha512-fetch", /* end of tuple */ ]')
      .replace("sha512-mail", String.raw`sha512-mail//left\"/*right*/`);
    expect(prismaEngineDigest(annotated)).toBe(original);
  });

  test("a resolved optional engine dependency changes the key", () => {
    const optional = engineLock.replace(
      '"@prisma/engines@7","",{}',
      '"@prisma/engines@7","",{"optionalDependencies":{"helper":"1"}}',
    );
    const installed = optional.replace(
      '"packages":{',
      '"packages":{"helper":["helper@1","",{},"sha512-helper"],',
    );
    expect(prismaEngineDigest(installed)).not.toBe(
      prismaEngineDigest(optional),
    );
    expect(
      prismaEngineDigest(installed.replace("sha512-helper", "sha512-next")),
    ).not.toBe(prismaEngineDigest(installed));
  });

  test.each([
    ["null", /lockfile must be an object/u],
    ['{"packages":{}}', /workspaces\/packages must be objects/u],
    [
      '{"workspaces":{"api":null},"packages":{}}',
      /workspace api must be an object/u,
    ],
    [
      '{"workspaces":{"api":{}},"packages":{}}',
      /workspace api must have a string name/u,
    ],
    [
      '{"workspaces":{},"packages":{"cli":{}}}',
      /package cli has an unexpected shape/u,
    ],
    [
      '{"workspaces":{},"packages":{"cli":[null]}}',
      /package cli has an unexpected shape/u,
    ],
    [
      engineLock.replace('{"@prisma/get-platform":"7"}', "[]"),
      /dependencies must be an object/u,
    ],
    [
      engineLock.replace(
        '"@prisma/get-platform":"7"',
        '"@prisma/get-platform":7',
      ),
      /entry @prisma\/get-platform must be a string/u,
    ],
  ] as const)("rejects malformed resolution data (%#)", (source, message) => {
    expect(() => prismaEngineDigest(source)).toThrow(message);
  });

  test("ignores an unrelated mail resolution", () => {
    expect(
      prismaEngineDigest(
        engineLock
          .replace("11.4.0", "11.4.1")
          .replace("sha512-mail", "sha512-new"),
      ),
    ).toBe(original);
  });

  test.each([
    "sha512-top",
    "sha512-fetch",
    "sha512-platform",
    "sha512-nested",
    "sha512-version",
    "sha512-local",
    "@prisma/engines@7",
  ])("invalidates on a change to %s", (part) => {
    expect(prismaEngineDigest(engineLock.replace(part, part + "1"))).not.toBe(
      original,
    );
  });

  test("includes global resolution settings", () => {
    expect(
      prismaEngineDigest(engineLock.replace("{", '{"overrides":{"pkg":"1"},')),
    ).not.toBe(original);
  });

  test("rejects incomplete graphs and unsupported lockfiles", () => {
    expect(() => prismaEngineDigest('{"workspaces":{},"packages":{}}')).toThrow(
      /Missing Prisma engines/u,
    );
    expect(() =>
      prismaEngineDigest(engineLock.replace("sha512-top", "")),
    ).toThrow(/integrity/u);
    expect(() =>
      prismaEngineDigest(
        engineLock.replace('"@prisma/get-platform":[', '"gone":['),
      ),
    ).toThrow(/get-platform/u);
    expect(() =>
      prismaEngineDigest(
        engineLock.replace('"@prisma/fetch-engine":[', '"gone":['),
      ),
    ).toThrow(/fetch-engine/u);
    expect(() =>
      prismaEngineDigest(engineLock.replace("lockfileVersion", "newFormat")),
    ).toThrow(/unknown lockfile key/u);
  });
});
