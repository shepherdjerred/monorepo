import { Glob } from "bun";
import { describe, expect, test } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { findComplianceErrors } from "./compliance-check.ts";
import {
  collectTypeScriptToolchainErrors,
  invokesAmbiguousTypeScriptCompiler,
} from "./compliance/typescript-toolchain.ts";
import {
  collectLintMaxWarningsErrors,
  collectLintTargetErrors,
} from "./compliance-required-scripts.ts";
import { isNoopScript } from "../misc/migration-core.ts";
import type { TestManifest } from "../ci/test-manifest-schema.ts";

const TurboConfigSchema = z
  .object({
    tasks: z
      .object({
        "//#compliance-check": z.object({ inputs: z.array(z.string()) }),
      })
      .loose(),
  })
  .loose();

function collectTaskInputs(root: string, patterns: string[]): string[] {
  const inputs = new Set<string>();
  for (const pattern of patterns) {
    const isExclusion = pattern.startsWith("!");
    const glob = isExclusion ? pattern.slice(1) : pattern;
    for (const file of new Glob(glob).scanSync({
      cwd: root,
      onlyFiles: true,
    })) {
      if (isExclusion) {
        inputs.delete(file);
      } else {
        inputs.add(file);
      }
    }
  }
  return [...inputs].sort((left, right) => left.localeCompare(right));
}

async function writeRootManifest(
  root: string,
  workspaces: string[],
  separateTests: TestManifest["separateTests"] = [],
): Promise<void> {
  await mkdir(`${root}/scripts`, { recursive: true });
  await Bun.write(
    `${root}/package.json`,
    JSON.stringify({ workspaces: [...workspaces, "scripts"] }),
  );
  await Bun.write(`${root}/scripts/package.json`, "{}");
  await Bun.write(`${root}/scripts/README.md`, "# scripts\n");
  await Bun.write(
    `${root}/scripts/ci-test-manifest.json`,
    JSON.stringify({
      $schema: "./ci-test-manifest.schema.json",
      version: 2,
      testlessWorkspaces: [],
      separateTests,
    }),
  );
  const topLevelPackages = [
    ...new Set(
      workspaces.flatMap((pattern) => {
        const cleaned = pattern.startsWith("!") ? pattern.slice(1) : pattern;
        if (!cleaned.startsWith("packages/")) return [];
        const name = cleaned.split("/")[1];
        return name !== undefined && !name.includes("*") ? [name] : [];
      }),
    ),
  ].sort((left, right) => left.localeCompare(right));
  if (topLevelPackages.length > 0) {
    await mkdir(`${root}/packages`, { recursive: true });
    await Bun.write(
      `${root}/packages/README.md`,
      topLevelPackages
        .map((name) => `| [${name}](${name}/) | ${name} |`)
        .join("\n") + "\n",
    );
  }
}

async function writeWorkspacePackage(
  root: string,
  directory: string,
  packageJson: unknown,
): Promise<void> {
  await mkdir(`${root}/${directory}`, { recursive: true });
  await Bun.write(
    `${root}/${directory}/package.json`,
    JSON.stringify(packageJson),
  );
  await Bun.write(`${root}/${directory}/README.md`, `# ${directory}\n`);
}

const compliantScripts = {
  build: "bun build.ts",
  test: "bun test",
  lint: "eslint .",
  typecheck: "PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit",
};

const localVerification = {
  package: "local-native",
  directory: "packages/local-native",
  reason: "Owner-requested local native verification.",
  localScripts: { build: "build:local", test: "test:local" },
} satisfies TestManifest["separateTests"][number];

const localNativeScripts = {
  "build:local": "cargo build --workspace --locked",
  "test:local": "cargo test --workspace --locked",
  lint: "cargo clippy --workspace --locked",
  typecheck: "cargo check --workspace --locked",
};

test("requires explicit manifest policy for local verification names", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-local-"));
  try {
    await writeRootManifest(root, [localVerification.directory]);
    await writeWorkspacePackage(root, localVerification.directory, {
      name: localVerification.package,
      scripts: localNativeScripts,
    });
    expect(await findComplianceErrors(root)).toEqual([
      "packages/local-native missing build script",
      "packages/local-native missing test script",
    ]);
    await writeRootManifest(
      root,
      [localVerification.directory],
      [localVerification],
    );
    expect(await findComplianceErrors(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test.each([
  ["build:local", undefined],
  ["build:local", "echo not implemented"],
  ["test:local", undefined],
  ["test:local", "true"],
])(
  "rejects missing or stubbed local %s commands (%s)",
  async (name, command) => {
    const root = await mkdtemp(path.join(tmpdir(), "compliance-local-"));
    try {
      await writeRootManifest(
        root,
        [localVerification.directory],
        [localVerification],
      );
      const scripts: Record<string, string> = Object.fromEntries(
        Object.entries(localNativeScripts).filter(([key]) => key !== name),
      );
      if (command !== undefined) scripts[name] = command;
      await writeWorkspacePackage(root, localVerification.directory, {
        name: localVerification.package,
        scripts,
      });
      expect(await findComplianceErrors(root)).toEqual([
        command === undefined
          ? `packages/local-native missing ${name} script`
          : `packages/local-native has no-op stub ${name} script: ${command}`,
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);

test("rejects stale local verification workspace identities", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-local-"));
  try {
    await writeRootManifest(
      root,
      [localVerification.directory],
      [localVerification],
    );
    await writeWorkspacePackage(root, localVerification.directory, {
      name: "wrong-package",
      scripts: localNativeScripts,
    });
    expect(await findComplianceErrors(root)).toEqual([
      "local verification package name does not match packages/local-native",
    ]);
    await writeRootManifest(
      root,
      [localVerification.directory],
      [{ ...localVerification, directory: "packages/missing" }],
    );
    expect(await findComplianceErrors(root)).toContain(
      "local verification workspace is not declared: packages/missing",
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("Turbo compliance inputs cover deeply nested workspace manifests", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-inputs-"));
  try {
    await writeRootManifest(root, [
      "packages/homelab/src/cdk8s",
      "packages/homelab/src/helm-types",
    ]);
    await writeWorkspacePackage(root, "packages/homelab/src/cdk8s", {});
    await writeWorkspacePackage(root, "packages/homelab/src/helm-types", {});
    await writeWorkspacePackage(
      root,
      "packages/homelab/node_modules/dependency",
      {},
    );
    await Bun.write(`${root}/scripts/checks/compliance-check.ts`, "");

    const turboConfig = TurboConfigSchema.parse(
      Bun.JSONC.parse(
        await Bun.file(
          path.join(import.meta.dir, "..", "..", "turbo.json"),
        ).text(),
      ),
    );

    expect(
      collectTaskInputs(root, turboConfig.tasks["//#compliance-check"].inputs),
    ).toEqual([
      "package.json",
      "packages/homelab/src/cdk8s/package.json",
      "packages/homelab/src/helm-types/package.json",
      "scripts/checks/compliance-check.ts",
      "scripts/ci-test-manifest.json",
      "scripts/package.json",
    ]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

describe("invokesAmbiguousTypeScriptCompiler", () => {
  test.each([
    "tsc --noEmit",
    "bunx tsc --noEmit",
    "bunx --no-install tsc --noEmit",
    "bunx --bun --verbose tsc --noEmit",
    "bunx -p typescript tsc --noEmit",
    "bun x tsc --noEmit",
    "bun --bun x --no-install tsc --noEmit",
    "bun --cwd=. x --silent tsc --noEmit",
    "bun --preload=./setup.ts x --no-install tsc --noEmit",
    "bun --conditions=development --smol x tsc --noEmit",
    "bun x --package typescript tsc --noEmit",
    "bun --if-present x tsc --noEmit",
    "bun --if-present --silent x tsc --noEmit",
    "bun --future-unknown-flag x tsc --noEmit",
    "bun run tsc --noEmit",
    "bun run --silent tsc --noEmit",
    "bun --if-present run tsc --noEmit",
    "env tsc --noEmit",
    "env NODE_OPTIONS=--max-old-space-size=4096 tsc --noEmit",
    "env -i NODE_OPTIONS=4096 tsc --noEmit",
    "env -u FOO NODE_OPTIONS=4096 tsc --noEmit",
    "/usr/bin/env tsc --noEmit",
    "env NODE_OPTIONS=4096 bun x tsc --noEmit",
    "env NODE_OPTIONS=4096 bun run tsc --noEmit",
    "env -S 'tsc --noEmit'",
    "env -S 'NODE_OPTIONS=x tsc'",
    "env --split-string='bun x tsc --noEmit'",
    "env -S 'bun run tsc --noEmit'",
    "env -S'tsc --noEmit'",
    "env -S'NODE_OPTIONS=x tsc'",
    "env -S'bun x tsc --noEmit'",
    "env -S'bun run tsc --noEmit'",
    "NODE_OPTIONS=--max-old-space-size=4096 tsc --noEmit",
    "CI=1 NODE_OPTIONS=--max-old-space-size=4096 tsc --noEmit",
    "PATH=node_modules/@typescript/native/bin:$PATH PATH=/usr/bin tsc --noEmit",
    "NODE_OPTIONS=--max-old-space-size=4096 bunx --no-install tsc --noEmit",
    "CI=1 NODE_OPTIONS=--max-old-space-size=4096 bun --bun x --no-install tsc --noEmit",
    "eslint . && bun --silent x --verbose tsc --noEmit",
  ])("recognizes %s", (command) => {
    expect(invokesAmbiguousTypeScriptCompiler(command)).toBe(true);
  });

  test.each([
    "PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit",
    "CI=1 PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit",
    "PATH=/usr/bin PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit",
    "env PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit",
    "env -S 'PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit'",
    "env -S'PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit'",
    'COMPILER="tsc --noEmit" eslint .',
    "env eslint .",
    "bun test tsc",
    "bun x eslint tsc",
    "bunx eslint tsc",
    "bun x --package tsc eslint",
    "bun --cwd . x --no-install tsc --noEmit",
    'echo "bun x tsc --noEmit"',
    "mybun x tsc --noEmit",
  ])("ignores %s", (command) => {
    expect(invokesAmbiguousTypeScriptCompiler(command)).toBe(false);
  });

  test("ignores bun run tsc when a tsc script is declared", () => {
    expect(
      invokesAmbiguousTypeScriptCompiler(
        "bun run tsc --noEmit",
        new Set(["tsc"]),
      ),
    ).toBe(false);
  });

  test("flags bun run tsc when no tsc script is declared", () => {
    expect(
      invokesAmbiguousTypeScriptCompiler(
        "bun run tsc --noEmit",
        new Set(["typecheck"]),
      ),
    ).toBe(true);
  });
});

describe("isNoopScript", () => {
  test.each([
    "true",
    ":",
    "echo",
    "echo not implemented",
    "echo\tnot implemented",
  ])("rejects %s", (command) => {
    expect(isNoopScript(command)).toBe(true);
  });

  test("accepts a real command", () => {
    expect(isNoopScript("bun test")).toBe(false);
  });
});

test("checks only root-declared workspaces", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-check-"));
  try {
    await writeRootManifest(root, ["packages/example"]);
    await writeWorkspacePackage(root, "packages/example", {
      scripts: compliantScripts,
      devDependencies: {
        "@typescript/native": "npm:typescript@7.0.2",
        typescript: "^6.0.3",
      },
    });
    await writeWorkspacePackage(root, "packages/example/generated", {
      scripts: { typecheck: "tsc --noEmit" },
    });

    expect(await findComplianceErrors(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("checks representative nested workspaces declared by the root", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-check-"));
  const nestedDirectories = [
    "packages/discord-plays-pokemon/packages/backend",
    "packages/homelab/src/cdk8s",
    "packages/scout-for-lol/packages/backend",
  ];
  try {
    await writeRootManifest(root, nestedDirectories);
    for (const directory of nestedDirectories) {
      const scripts: Record<string, string> = {
        ...compliantScripts,
        typecheck: "tsc --noEmit",
      };
      // Mirror the real package: its build exemption only stays valid while
      // the script is absent, and a used exemption is not reported as stale.
      if (directory === "packages/discord-plays-pokemon/packages/backend") {
        delete scripts["build"];
      }
      await writeWorkspacePackage(root, directory, {
        scripts,
        devDependencies: {
          typescript: "^6.0.3",
        },
      });
    }

    expect(await findComplianceErrors(root)).toEqual(
      nestedDirectories.flatMap((directory) => [
        `${directory} must declare @typescript/native as npm:typescript@7.0.2`,
        `${directory} script typecheck invokes ambiguous tsc instead of PATH=node_modules/@typescript/native/bin:$PATH tsc`,
      ]),
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("keeps root-excluded workspace paths out of compliance checks", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-check-"));
  try {
    await writeRootManifest(root, [
      "packages/**",
      "!packages/example/generated",
    ]);
    await writeWorkspacePackage(root, "packages/example", {
      scripts: compliantScripts,
      devDependencies: {
        "@typescript/native": "npm:typescript@7.0.2",
      },
    });
    await writeWorkspacePackage(root, "packages/example/generated", {
      scripts: { typecheck: "tsc --noEmit" },
    });

    expect(await findComplianceErrors(root)).toEqual([
      "package.json contains excluded workspaces (!packages/...)",
    ]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("rejects duplicate root workspace patterns", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-check-"));
  try {
    await writeRootManifest(root, ["packages/example", "packages/example"]);

    await expect(findComplianceErrors(root)).rejects.toThrow(
      "duplicate workspace pattern: packages/example",
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test.each([
  ["unsafe", "../outside", "without parent traversal"],
  ["unmatched", "packages/missing", "matched no packages"],
])("rejects %s root workspace patterns", async (_, pattern, message) => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-check-"));
  try {
    await writeRootManifest(root, [pattern]);

    await expect(findComplianceErrors(root)).rejects.toThrow(message);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test.each([
  "bunx --no-install tsc --noEmit",
  "bun --bun x --no-install tsc --noEmit",
])(
  "rejects ambiguous compiler command %s and a missing native alias",
  async (typecheck) => {
    const root = await mkdtemp(path.join(tmpdir(), "compliance-check-"));
    try {
      await writeRootManifest(root, ["packages/example"]);
      await writeWorkspacePackage(root, "packages/example", {
        scripts: {
          ...compliantScripts,
          typecheck,
        },
        devDependencies: { typescript: "^6.0.3" },
      });

      const errors = await findComplianceErrors(root);
      expect(errors).toContain(
        "packages/example script typecheck invokes ambiguous tsc instead of PATH=node_modules/@typescript/native/bin:$PATH tsc",
      );
      expect(errors).toContain(
        "packages/example must declare @typescript/native as npm:typescript@7.0.2",
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);

test("accepts bunx @typescript/native as the native compiler", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-check-"));
  try {
    await writeRootManifest(root, ["packages/example"]);
    await writeWorkspacePackage(root, "packages/example", {
      scripts: {
        ...compliantScripts,
        typecheck: "bunx --no-install @typescript/native --noEmit",
      },
      devDependencies: {
        "@typescript/native": "npm:typescript@7.0.2",
        typescript: "^6.0.3",
      },
    });

    expect(await findComplianceErrors(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

describe("tsrs checks", () => {
  test("accepts an explicit project check alongside native declaration emit", () => {
    expect(
      collectTypeScriptToolchainErrors("packages/example", {
        scripts: {
          build:
            "PATH=node_modules/@typescript/native/bin:$PATH tsc --emitDeclarationOnly",
          typecheck:
            "astro sync && bun --no-install run tsrs -p tsconfig.json --noEmit",
        },
        devDependencies: {
          tsrs: "catalog:",
          "@typescript/native": "npm:typescript@7.0.2",
        },
      }),
    ).toEqual([]);
  });

  test("requires the catalog dependency in the workspace that uses tsrs", () => {
    expect(
      collectTypeScriptToolchainErrors("packages/example", {
        scripts: { typecheck: "bun --no-install run tsrs --noEmit" },
      }),
    ).toEqual(["packages/example must declare tsrs as catalog:"]);
  });

  test.each([
    "bunx tsrs --noEmit",
    "bun run tsrs --noEmit",
    "bun --no-install run tsrs",
    "bun --no-install run tsrs --noEmit false",
    "bun --no-install run tsrs --noEmit --watch",
  ])("rejects an unpinned or non-checking command %s", (typecheck) => {
    expect(
      collectTypeScriptToolchainErrors("packages/example", {
        scripts: { typecheck },
        devDependencies: { tsrs: "catalog:" },
      }),
    ).toEqual([
      "packages/example script typecheck must invoke tsrs as bun --no-install run tsrs --noEmit",
    ]);
  });
});

test("rejects native compiler aliases that no script invokes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-check-"));
  try {
    await writeRootManifest(root, ["packages/example"]);
    await writeWorkspacePackage(root, "packages/example", {
      scripts: { ...compliantScripts, typecheck: "astro check" },
      devDependencies: {
        "@typescript/native": "npm:typescript@7.0.2",
        typescript: "^6.0.3",
      },
    });

    expect(await findComplianceErrors(root)).toContain(
      "packages/example declares @typescript/native without invoking the native compiler",
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

const splitScripts = {
  build: "gradle assemble",
  test: "gradle test",
  "lint:jvm": "gradle spotlessCheck",
  "lint:ts": "eslint .",
  "typecheck:jvm": "gradle compileJava",
  "typecheck:ts": "PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit",
};

async function errorsFor(
  scripts: Record<string, string>,
  tasks: Record<string, { dependsOn: string[] }>,
): Promise<string[]> {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-transit-"));
  try {
    await writeRootManifest(root, ["packages/split"]);
    await writeWorkspacePackage(root, "packages/split", {
      scripts,
      devDependencies: { "@typescript/native": "npm:typescript@7.0.2" },
    });
    await Bun.write(
      `${root}/packages/split/turbo.json`,
      JSON.stringify({ extends: ["//"], tasks }),
    );
    return await findComplianceErrors(root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

describe("lint and typecheck as Turbo transit tasks", () => {
  test("accepts transit tasks over the package's own real scripts", async () => {
    expect(
      await errorsFor(splitScripts, {
        lint: { dependsOn: ["lint:jvm", "lint:ts"] },
        typecheck: { dependsOn: ["typecheck:jvm", "typecheck:ts"] },
      }),
    ).toEqual([]);
  });

  test("rejects a transit task over a missing or no-op script", async () => {
    expect(
      await errorsFor(
        { ...splitScripts, "lint:ts": "true" },
        {
          lint: { dependsOn: ["lint:jvm", "lint:ts"] },
          typecheck: { dependsOn: ["typecheck:jvm", "typecheck:missing"] },
        },
      ),
    ).toEqual([
      "packages/split missing lint script",
      "packages/split missing typecheck script",
    ]);
  });

  test("rejects a transit task over another package's task", async () => {
    expect(
      await errorsFor(splitScripts, {
        lint: { dependsOn: ["^lint"] },
        typecheck: { dependsOn: ["typecheck:jvm", "typecheck:ts"] },
      }),
    ).toEqual(["packages/split missing lint script"]);
  });
});

describe("turbo.json //#knip #generate sync", () => {
  test("flags missing Prisma generate dependencies and stale #generate entries", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "compliance-knip-"));
    try {
      await writeRootManifest(root, ["packages/svc"]);
      await writeWorkspacePackage(root, "packages/svc", {
        name: "@shepherdjerred/svc",
        scripts: { ...compliantScripts, generate: "prisma generate" },
        devDependencies: { "@typescript/native": "npm:typescript@7.0.2" },
      });
      await mkdir(`${root}/packages/svc/prisma`, { recursive: true });
      await Bun.write(`${root}/packages/svc/prisma/schema.prisma`, "");
      await Bun.write(
        `${root}/turbo.json`,
        JSON.stringify({
          tasks: {
            "//#knip": {
              dependsOn: ["@shepherdjerred/removed#generate"],
            },
          },
        }),
      );
      expect(await findComplianceErrors(root)).toEqual([
        "turbo.json //#knip dependsOn is missing @shepherdjerred/svc#generate (workspace generates gitignored Prisma/CDKTN code)",
        "turbo.json //#knip dependsOn lists stale @shepherdjerred/removed#generate (no workspace with a generate script has that name)",
      ]);

      await Bun.write(`${root}/turbo.json`, JSON.stringify({ tasks: {} }));
      expect(await findComplianceErrors(root)).toEqual([
        "turbo.json //#knip dependsOn is missing @shepherdjerred/svc#generate (workspace generates gitignored Prisma/CDKTN code)",
      ]);

      await Bun.write(
        `${root}/turbo.json`,
        JSON.stringify({ tasks: { "//#knip": {} } }),
      );
      expect(await findComplianceErrors(root)).toEqual([
        "turbo.json //#knip dependsOn is missing @shepherdjerred/svc#generate (workspace generates gitignored Prisma/CDKTN code)",
      ]);

      await Bun.write(
        `${root}/turbo.json`,
        JSON.stringify({
          tasks: {
            "//#knip": {
              dependsOn: ["@shepherdjerred/svc#generate"],
            },
          },
        }),
      );
      expect(await findComplianceErrors(root)).toEqual([]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});

async function withNestedConfig(
  lint: string,
  nestedConfig: boolean,
): Promise<string[]> {
  const root = await mkdtemp(path.join(tmpdir(), "compliance-lint-"));
  try {
    await mkdir(`${root}/packages/app/packages/child`, { recursive: true });
    if (nestedConfig) {
      await Bun.write(
        `${root}/packages/app/packages/child/oxlint.config.ts`,
        "export default {};",
      );
    }
    return await collectLintTargetErrors({
      root,
      directory: "packages/app",
      scripts: { lint },
      workspaces: ["packages/app", "packages/app/packages/child"],
      allowlist: new Set(),
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

describe("oxlint-run lint targets", () => {
  const nothingAllowed: ReadonlySet<string> = new Set();
  const lintErrors = async (
    lint: string,
    options: {
      allowlist?: ReadonlySet<string>;
      scripts?: Record<string, string>;
    } = {},
  ) =>
    await collectLintTargetErrors({
      root: "/nonexistent",
      directory: "packages/app",
      scripts: options.scripts ?? { lint },
      workspaces: [],
      allowlist: options.allowlist ?? nothingAllowed,
    });

  test.each([
    "oxlint-run .",
    "oxlint-run -c ../../oxlint.config.ts . --max-warnings=0 && check-architecture",
    "oxlint-run . --max-warnings 0 --no-astro-check",
    "astro check && oxlint-run --config=../oxlint.config.ts . --max-warnings=0",
    "node ./dist/oxlint-run.js . --max-warnings=0",
    "eslint src",
  ])("accepts %s", async (lint) => {
    expect(await lintErrors(lint)).toEqual([]);
  });

  test.each([
    ["oxlint-run src", "[src]"],
    ["oxlint-run . extra.ts", "[., extra.ts]"],
    ["oxlint-run scripts src --max-warnings=0", "[scripts, src]"],
    ["oxlint-run --max-warnings=0", "[]"],
    ["bun run build && oxlint-run -c ../../oxlint.config.ts src", "[src]"],
    ["oxlint-run . && oxlint-run test", "[test]"],
  ])("rejects the path list in %s", async (lint, targets) => {
    expect(await lintErrors(lint)).toEqual([
      `packages/app lint script passes ${targets} to oxlint-run: lint exactly "." so new files are linted by default`,
    ]);
  });

  test("covers prelint and lint:* scripts and ignores other scripts", async () => {
    expect(
      await lintErrors("", {
        scripts: {
          lint: "oxlint-run .",
          prelint: "oxlint-run scripts",
          "lint:bootstrap": "oxlint-run scripts/ci/*.ts",
          "lint:ts": "oxlint-run .",
          format: "oxlint-run src",
        },
      }),
    ).toEqual([
      expect.stringContaining("packages/app prelint script passes [scripts]"),
      expect.stringContaining(
        "packages/app lint:bootstrap script passes [scripts/ci/*.ts]",
      ),
    ]);
  });

  test("an allowlisted workspace may keep a path list", async () => {
    expect(
      await lintErrors("oxlint-run src", {
        allowlist: new Set(["packages/app"]),
      }),
    ).toEqual([]);
  });

  test("an allowlisted workspace that already lints . is stale", async () => {
    expect(
      await lintErrors("oxlint-run . --max-warnings=0", {
        allowlist: new Set(["packages/app"]),
      }),
    ).toEqual([
      'stale lint path-list allowlist entry packages/app: its oxlint-run targets are already "."; remove it from lintPathListAllowlist',
    ]);
  });

  describe("parent workspaces with nested oxlint configs", () => {
    test("requires --disable-nested-config", async () => {
      expect(await withNestedConfig("oxlint-run .", true)).toEqual([
        'packages/app lint script lints "." in a workspace with nested oxlint configs: add --disable-nested-config',
      ]);
    });

    test("accepts --disable-nested-config or an --ignore-pattern", async () => {
      expect(
        await withNestedConfig("oxlint-run . --disable-nested-config", true),
      ).toEqual([]);
      expect(
        await withNestedConfig(
          "oxlint-run . --ignore-pattern=packages/**",
          true,
        ),
      ).toEqual([]);
    });

    test("ignores nested workspaces that own no oxlint config", async () => {
      expect(await withNestedConfig("oxlint-run .", false)).toEqual([]);
    });
  });

  test("findComplianceErrors fails a workspace whose lint passes a path list", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "compliance-lint-path-"));
    try {
      await writeRootManifest(root, ["packages/svc"]);
      await writeWorkspacePackage(root, "packages/svc", {
        scripts: {
          ...compliantScripts,
          lint: "oxlint-run src --max-warnings=0",
        },
        devDependencies: { "@typescript/native": "npm:typescript@7.0.2" },
      });
      expect(await findComplianceErrors(root)).toEqual([
        expect.stringContaining("packages/svc lint script passes [src]"),
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});

function maxWarningsErrors(scripts: Record<string, string>): string[] {
  return collectLintMaxWarningsErrors({
    directory: "packages/app",
    scripts,
  });
}

describe("oxlint-run --max-warnings=0 enforcement", () => {
  test.each([
    "oxlint-run . --max-warnings=0",
    "oxlint-run . --max-warnings 0",
    "oxlint-run -c ../../oxlint.config.ts . --max-warnings=0 && check-architecture",
    "astro check && oxlint-run . --max-warnings=0 --no-error-on-unmatched-pattern",
    "node ./dist/oxlint-run.js . --max-warnings=0",
    "eslint .",
  ])("accepts %s", (lint) => {
    expect(maxWarningsErrors({ lint })).toEqual([]);
  });

  test.each([
    "oxlint-run .",
    "oxlint-run . && check-architecture",
    "oxlint-run . --max-warnings=1",
    "oxlint-run . --max-warnings 5",
    "oxlint-run . --max-warnings=0 --max-warnings=5",
    "oxlint-run . --max-warnings=0 && oxlint-run src",
  ])("rejects %s", (lint) => {
    expect(maxWarningsErrors({ lint })).toEqual([
      "packages/app lint script invokes oxlint-run without --max-warnings=0",
    ]);
  });

  test("covers prelint and lint:* scripts and ignores lint:fix and non-lint scripts", () => {
    expect(
      maxWarningsErrors({
        lint: "oxlint-run . --max-warnings=0",
        prelint: "oxlint-run .",
        "lint:bootstrap": "oxlint-run scripts/ci/*.ts",
        "lint:ts": "oxlint-run .",
        "lint:fix": "oxlint-run . --fix",
        format: "oxlint-run .",
      }),
    ).toEqual([
      "packages/app prelint script invokes oxlint-run without --max-warnings=0",
      "packages/app lint:bootstrap script invokes oxlint-run without --max-warnings=0",
      "packages/app lint:ts script invokes oxlint-run without --max-warnings=0",
    ]);
  });

  test("findComplianceErrors fails a workspace whose lint omits --max-warnings=0", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "compliance-lint-max-warnings-"),
    );
    try {
      await writeRootManifest(root, ["packages/svc"]);
      await writeWorkspacePackage(root, "packages/svc", {
        scripts: { ...compliantScripts, lint: "oxlint-run ." },
        devDependencies: { "@typescript/native": "npm:typescript@7.0.2" },
      });
      expect(await findComplianceErrors(root)).toEqual([
        "packages/svc lint script invokes oxlint-run without --max-warnings=0",
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
