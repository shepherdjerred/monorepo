import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { findComplianceErrors } from "../compliance-check.ts";
import { collectTsconfigErrors } from "./tsconfig-strictness.ts";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "tsconfig-strictness-"));
  await Bun.write(
    `${root}/tsconfig.base.json`,
    JSON.stringify({ compilerOptions: { strict: true } }),
  );
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

async function writeJson(
  relativePath: string,
  content: unknown,
): Promise<void> {
  await Bun.write(`${root}/${relativePath}`, JSON.stringify(content, null, 2));
}

describe("collectTsconfigErrors", () => {
  test("accepts workspaces extending tsconfig.base.json directly or transitively", async () => {
    await writeJson("packages/direct/tsconfig.json", {
      extends: "../../tsconfig.base.json",
      compilerOptions: { noEmit: true },
    });
    await writeJson("packages/chained/tsconfig.scripts.json", {
      extends: "../../tsconfig.base.json",
    });
    await writeJson("packages/chained/tsconfig.json", {
      extends: "./tsconfig.scripts.json",
    });
    await writeJson("packages/strictest/tsconfig.json", {
      extends: [
        "@tsconfig/strictest/tsconfig.json",
        "@tsconfig/node-lts/tsconfig.json",
      ],
    });
    await writeJson("packages/astro-site/tsconfig.json", {
      extends: "astro/tsconfigs/strictest",
      compilerOptions: { noUncheckedIndexedAccess: true },
    });

    expect(
      await collectTsconfigErrors(root, [
        "packages/direct",
        "packages/chained",
        "packages/strictest",
        "packages/astro-site",
        "packages/no-tsconfig",
      ]),
    ).toEqual([]);
  });

  test.each([
    "strict",
    "noUncheckedIndexedAccess",
    "exactOptionalPropertyTypes",
    "verbatimModuleSyntax",
  ] as const)("rejects weakening compilerOptions.%s to false", async (flag) => {
    await writeJson("packages/weak/tsconfig.json", {
      extends: "../../tsconfig.base.json",
      compilerOptions: { [flag]: false },
    });

    expect(await collectTsconfigErrors(root, ["packages/weak"])).toEqual([
      `packages/weak/tsconfig.json weakens compilerOptions.${flag} to false`,
    ]);
  });

  test.each([
    "strict",
    "noUncheckedIndexedAccess",
    "exactOptionalPropertyTypes",
    "verbatimModuleSyntax",
  ] as const)(
    "rejects weakening compilerOptions.%s to false in an intermediate local base config",
    async (flag) => {
      await writeJson("packages/chained/tsconfig.base.json", {
        extends: "../../tsconfig.base.json",
        compilerOptions: { [flag]: false },
      });
      await writeJson("packages/chained/tsconfig.json", {
        extends: "./tsconfig.base.json",
      });

      expect(await collectTsconfigErrors(root, ["packages/chained"])).toEqual([
        `packages/chained/tsconfig.json weakens compilerOptions.${flag} to false via packages/chained/tsconfig.base.json`,
      ]);
    },
  );

  test("allows an intermediate local base weakening when the leaf tsconfig overrides it back to true", async () => {
    await writeJson("packages/restored/tsconfig.base.json", {
      extends: "../../tsconfig.base.json",
      compilerOptions: { noUncheckedIndexedAccess: false },
    });
    await writeJson("packages/restored/tsconfig.json", {
      extends: "./tsconfig.base.json",
      compilerOptions: { noUncheckedIndexedAccess: true },
    });

    expect(await collectTsconfigErrors(root, ["packages/restored"])).toEqual(
      [],
    );
  });

  test("allows an earlier weakening in extends array when a later approved base restores it", async () => {
    await writeJson("packages/restored-by-base/tsconfig.weak.json", {
      compilerOptions: { strict: false },
    });
    await writeJson("packages/restored-by-base/tsconfig.json", {
      extends: ["./tsconfig.weak.json", "../../tsconfig.base.json"],
    });

    await writeJson("packages/restored-via-intermediate/tsconfig.weak.json", {
      compilerOptions: { strict: false },
    });
    await writeJson("packages/restored-via-intermediate/tsconfig.strict.json", {
      extends: "../../tsconfig.base.json",
    });
    await writeJson("packages/restored-via-intermediate/tsconfig.json", {
      extends: ["./tsconfig.weak.json", "./tsconfig.strict.json"],
    });

    expect(
      await collectTsconfigErrors(root, [
        "packages/restored-by-base",
        "packages/restored-via-intermediate",
      ]),
    ).toEqual([]);
  });

  test("preserves explicitly permitted homelab exactOptionalPropertyTypes exception while catching other weakenings", async () => {
    await writeJson("packages/homelab/tsconfig.base.json", {
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: false,
      },
    });
    await writeJson("packages/homelab-cdktn/tsconfig.json", {
      extends: "../homelab/tsconfig.base.json",
    });

    expect(
      await collectTsconfigErrors(root, ["packages/homelab-cdktn"]),
    ).toEqual([]);

    await writeJson("packages/homelab/tsconfig.base.json", {
      compilerOptions: {
        strict: false,
        exactOptionalPropertyTypes: false,
      },
    });

    expect(
      await collectTsconfigErrors(root, ["packages/homelab-cdktn"]),
    ).toEqual([
      "packages/homelab-cdktn/tsconfig.json weakens compilerOptions.strict to false via packages/homelab/tsconfig.base.json",
    ]);
  });

  test("rejects a standalone tsconfig that drops extends", async () => {
    await writeJson("packages/standalone/tsconfig.json", {
      compilerOptions: { strict: true, noEmit: true },
    });

    expect(await collectTsconfigErrors(root, ["packages/standalone"])).toEqual([
      "packages/standalone/tsconfig.json must extend tsconfig.base.json (or astro/tsconfigs/strictest / @tsconfig/strictest)",
    ]);
  });

  test("rejects an Astro tsconfig without explicit noUncheckedIndexedAccess: true", async () => {
    await writeJson("packages/site/tsconfig.json", {
      extends: "astro/tsconfigs/strictest",
      compilerOptions: { ignoreDeprecations: "6.0" },
    });

    expect(await collectTsconfigErrors(root, ["packages/site"])).toEqual([
      "packages/site/tsconfig.json extends astro/tsconfigs/strictest without compilerOptions.noUncheckedIndexedAccess: true",
    ]);
  });

  test("flags stale standalone allowlist entries once they adopt tsconfig.base.json", async () => {
    await writeJson("packages/discord-video-stream/tsconfig.json", {
      extends: "../../tsconfig.base.json",
    });

    expect(
      await collectTsconfigErrors(root, ["packages/discord-video-stream"]),
    ).toEqual([
      "stale standalone tsconfig allowlist entry packages/discord-video-stream: remove it from STANDALONE_TSCONFIG_ALLOWLIST",
    ]);
  });
});

describe("findComplianceErrors tsconfig strictness integration", () => {
  test("compliance-check fails on negative fixtures that weaken strictness or drop extends", async () => {
    await writeJson("package.json", {
      workspaces: ["packages/bad-weak", "packages/bad-standalone"],
    });
    await writeJson("scripts/ci-test-manifest.json", {
      $schema: "./ci-test-manifest.schema.json",
      version: 2,
      testlessWorkspaces: [],
      separateTests: [],
    });
    const compliantScripts = {
      build: "bun build src/index.ts",
      test: "bun test",
      lint: "oxlint-run . --max-warnings=0",
      typecheck: "PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit",
    };
    const devDependencies = { "@typescript/native": "npm:typescript@7.0.2" };
    for (const dir of ["packages/bad-weak", "packages/bad-standalone"]) {
      await writeJson(`${dir}/package.json`, {
        name: dir,
        scripts: compliantScripts,
        devDependencies,
      });
    }
    await writeJson("packages/bad-weak/tsconfig.json", {
      extends: "../../tsconfig.base.json",
      compilerOptions: {
        strict: false,
        exactOptionalPropertyTypes: false,
        noUncheckedIndexedAccess: false,
      },
    });
    await writeJson("packages/bad-standalone/tsconfig.json", {
      compilerOptions: { strict: true },
    });

    const errors = await findComplianceErrors(root);
    expect(errors).toContain(
      "packages/bad-weak/tsconfig.json weakens compilerOptions.strict to false",
    );
    expect(errors).toContain(
      "packages/bad-weak/tsconfig.json weakens compilerOptions.noUncheckedIndexedAccess to false",
    );
    expect(errors).toContain(
      "packages/bad-weak/tsconfig.json weakens compilerOptions.exactOptionalPropertyTypes to false",
    );
    expect(errors).toContain(
      "packages/bad-standalone/tsconfig.json must extend tsconfig.base.json (or astro/tsconfigs/strictest / @tsconfig/strictest)",
    );
  });
});
