import { expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import ts from "typescript";
import { verifyToolchain } from "./verify/toolchain.ts";

const repository = path.join(import.meta.dir, "../..");
const Summary = z.object({
  tasks: z.array(
    z.object({
      taskId: z.string(),
      hash: z.string(),
      cache: z.object({ status: z.string() }).optional(),
    }),
  ),
});

function moduleReferences(file: string, text: string): string[] {
  if (!/\.[cm]?[jt]sx?$/u.test(file)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const references: string[] = [];
  function visit(node: ts.Node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    )
      references.push(node.moduleSpecifier.text);
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    )
      references.push(node.argument.literal.text);
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      const argument = node.arguments[0];
      if (argument === undefined || !ts.isStringLiteral(argument))
        throw new Error(
          `Exported helper ${file} has a dynamic module reference; declare and verify its inputs`,
        );
      references.push(argument.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return references;
}

function libraryMatcher(inputs: readonly string[]) {
  const includes: Bun.Glob[] = [];
  const excludes: Bun.Glob[] = [];
  for (const pattern of inputs) {
    const negated = pattern.startsWith("!");
    const glob = negated ? pattern.slice(1) : pattern;
    const list = negated ? excludes : includes;
    list.push(new Bun.Glob(glob.replace("$TURBO_ROOT$/", "../")));
  }
  return (file: string) =>
    includes.some((glob) => glob.match(file)) &&
    !excludes.some((glob) => glob.match(file));
}

test("the library dependency hash covers every export, local import and workspace import", async () => {
  const manifest = z
    .object({
      exports: z.record(
        z.string(),
        z.union([z.string(), z.record(z.string(), z.string())]),
      ),
      dependencies: z.record(z.string(), z.string()),
      devDependencies: z.record(z.string(), z.string()),
    })
    .parse(
      await Bun.file(path.join(repository, "scripts/package.json")).json(),
    );
  const parsed = ts.parseConfigFileTextToJson(
    "turbo.json",
    await Bun.file(path.join(repository, "scripts/turbo.json")).text(),
  );
  expect(parsed.error).toBeUndefined();
  const config = z
    .object({
      tasks: z.object({
        build: z.object({
          inputs: z.array(z.string()),
          dependsOn: z.array(z.string()),
        }),
      }),
    })
    .parse(parsed.config).tasks.build;
  const covers = libraryMatcher(config.inputs);
  expect(covers("package.json")).toBe(true);
  expect(covers("lib/gates/contract-tests.ts")).toBe(false);
  expect(covers("lib/run.test.ts")).toBe(false);
  expect(covers("ci/publish-delivery.ts")).toBe(false);
  const pending = Object.values(manifest.exports)
    .flatMap((value) =>
      typeof value === "string" ? [value] : Object.values(value),
    )
    .map((file) => path.posix.normalize(file));
  const visited = new Set<string>();
  const dependencies = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
  };
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (visited.has(file)) continue;
    visited.add(file);
    expect(
      covers(file),
      `Unhashed exported helper or local import: ${file}`,
    ).toBe(true);
    const text = await Bun.file(path.join(repository, "scripts", file)).text();
    for (const specifier of moduleReferences(file, text)) {
      if (specifier.startsWith(".")) {
        pending.push(
          path.posix.normalize(
            path.posix.join(path.posix.dirname(file), specifier),
          ),
        );
        continue;
      }
      const workspace = Object.entries(dependencies).find(
        ([name, range]) =>
          range.startsWith("workspace:") &&
          (specifier === name || specifier.startsWith(`${name}/`)),
      );
      if (workspace !== undefined)
        expect(
          config.dependsOn,
          `Unhashed exported workspace import: ${specifier}`,
        ).toContain(
          workspace[0] === "@shepherdjerred/delivery"
            ? "@shepherdjerred/delivery#build:library"
            : `${workspace[0]}#build`,
        );
    }
  }
});

const launcherInputs = [
  "scripts/release/publish-launcher.ts",
  "packages/glitter-boys-launcher/scripts/release-manifest.ts",
  "packages/native-release/src/windows.ts",
];

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "root-library-inputs-"));
  await Bun.write(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "root-library-fixture",
      private: true,
      packageManager: `bun@${Bun.version}`,
      workspaces: ["scripts", "packages/*"],
    }),
  );
  await Bun.write(
    path.join(root, ".gitignore"),
    ".turbo/\n**/results/\nnode_modules/\n",
  );
  await Bun.write(
    path.join(root, "turbo.json"),
    Bun.file(path.join(repository, "turbo.json")),
  );
  await Bun.write(
    path.join(root, "scripts/turbo.json"),
    Bun.file(path.join(repository, "scripts/turbo.json")),
  );
  await Bun.write(
    path.join(root, "scripts/package.json"),
    JSON.stringify({
      name: "@shepherdjerred/root-scripts",
      scripts: { test: "true" },
      dependencies: {
        "@shepherdjerred/version-catalog": "workspace:*",
        "@shepherdjerred/s3-signed-request": "workspace:*",
        "@shepherdjerred/delivery": "workspace:*",
        "@shepherdjerred/ops-model": "workspace:*",
      },
    }),
  );
  await Bun.write(
    path.join(root, "packages/script-kit/package.json"),
    JSON.stringify({
      name: "@shepherdjerred/script-kit",
      scripts: { "ensure-prisma-engines": "bun src/ensure-prisma-engines.ts" },
    }),
  );
  for (const name of [
    "version-catalog",
    "s3-signed-request",
    "delivery",
    "ops-model",
  ])
    await Bun.write(
      path.join(root, `packages/${name}/package.json`),
      JSON.stringify({
        name: `@shepherdjerred/${name}`,
        scripts: { build: "true" },
      }),
    );
  await Bun.write(
    path.join(root, "packages/consumer/package.json"),
    JSON.stringify({
      name: "consumer",
      scripts: {
        test: 'bun -e \'await Bun.write("results/proof.txt", "executed")\'',
      },
      dependencies: { "@shepherdjerred/root-scripts": "workspace:*" },
    }),
  );
  await Bun.write(
    path.join(root, "packages/consumer/turbo.json"),
    JSON.stringify({
      extends: ["//"],
      tasks: { test: { outputs: ["results/**"] } },
    }),
  );
  for (const file of [
    "scripts/lib/run.ts",
    "scripts/lib/gates/contract-tests.ts",
    "scripts/lib/sites/build.ts",
    "scripts/lib/ci/task-diagnostics.ts",
    "scripts/lib/sites/indexnow.ts",
    "scripts/lib/ci/ci-object-store-retry.ts",
    "scripts/lib/e2e/e2e-port.ts",
    ...launcherInputs,
    "packages/version-catalog/src/catalog.json",
    "packages/s3-signed-request/src/index.ts",
    "packages/delivery/prisma/schema.prisma",
    "packages/delivery/registrations/v2/example/prod/recipe.json",
    "packages/delivery/src/client/components/confirm-dialog.tsx",
    "packages/delivery/src/shared/contract.ts",
    "packages/artifacts/src/client/main.tsx",
    "packages/errors/Dockerfile",
    "packages/media/src/client/main.tsx",
    "packages/ops-model/src/catalog.ts",
    "packages/version-catalog/src/image-registry.ts",
    "ci/scripts/images/image-targets.ts",
    "scripts/ci/publish-delivery.ts",
    "packages/script-kit/src/ensure-prisma-engines.ts",
  ])
    await Bun.write(
      path.join(root, file),
      file.endsWith(".json")
        ? '{"version":1}\n'
        : "export const version = 1;\n",
    );
  for (const args of [
    ["init", "--quiet"],
    ["add", "."],
  ])
    expect(
      Bun.spawnSync(["git", ...args], { cwd: root, windowsHide: true })
        .exitCode,
    ).toBe(0);
  return root;
}

function turbo(
  root: string,
  mode: "dry" | "run" = "dry",
  ci?: Awaited<ReturnType<typeof verifyToolchain>>,
  selection = [
    "test",
    "--filter=consumer",
    "--filter=@shepherdjerred/root-scripts",
  ],
) {
  const result = Bun.spawnSync(
    [
      path.join(repository, "node_modules/.bin/turbo"),
      "run",
      ...selection,
      "--cache=local:rw",
      ...(ci === undefined ? [] : [ci.configArgument]),
      ...(mode === "dry" ? ["--dry=json"] : ["--summarize"]),
    ],
    {
      cwd: root,
      // This temporary repository has no local native binary for the broker.
      env: {
        ...Bun.env,
        ...ci?.environment,
        TURBO_BINARY_PATH: undefined,
        TURBO_TELEMETRY_DISABLED: "1",
      },
      windowsHide: true,
    },
  );
  expect(
    result.exitCode,
    result.stderr.toString() + result.stdout.toString(),
  ).toBe(0);
  return result.stdout.toString();
}
function hashes(root: string, selection?: string[]) {
  return Object.fromEntries(
    Summary.parse(
      JSON.parse(turbo(root, "dry", undefined, selection)),
    ).tasks.map((t) => [t.taskId, t.hash]),
  );
}

test("browser reuse follows the server source, port helper and browser image", async () => {
  const root = await fixture();
  try {
    for (const name of [
      "media",
      "delivery",
      "tasknotes-web",
      "tasknotes-server",
    ]) {
      for (const file of ["package.json", "turbo.json"]) {
        const relative = `packages/${name}/${file}`;
        await Bun.write(
          path.join(root, relative),
          Bun.file(path.join(repository, relative)),
        );
      }
    }
    const web = "@shepherdjerred/tasknotes-web#test:e2e";
    const e2e = [
      web,
      "@shepherdjerred/media#test:e2e",
      "@shepherdjerred/delivery#test:e2e",
    ];
    const browser = "@shepherdjerred/delivery#test:browser";
    await using ci = await verifyToolchain(repository);
    const snapshot = (image: string) => {
      const config = {
        ...ci,
        environment: { ...ci.environment, CI_PLAYWRIGHT_IMAGE: image },
      };
      const output = turbo(root, "dry", config, [...e2e, browser]);
      const { tasks } = Summary.parse(JSON.parse(output));
      return Object.fromEntries(tasks.map((task) => [task.taskId, task.hash]));
    };
    const before = snapshot("first");
    const second = snapshot("second");
    for (const task of [...e2e, browser]) {
      expect(before[task], task).toBeDefined();
      expect(second[task], task).not.toBe(before[task]);
    }
    await Bun.write(path.join(root, "scripts/lib/e2e/e2e-port.ts"), "changed");
    const port = snapshot("first");
    for (const task of e2e) expect(port[task], task).not.toBe(before[task]);
    expect(port[browser]).toBe(before[browser]);
    await Bun.write(
      path.join(root, "packages/tasknotes-server/src/index.ts"),
      "changed",
    );
    const server = snapshot("first");
    expect(server[web]).not.toBe(port[web]);
    expect(server["tasknotes-server#build"]).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

const temporalGroups = [
  "unit-activities",
  "unit-core",
  "workflows-core",
  "workflows-media",
  "workflows-delivery-ci",
].map((group) => `test:ci:${group}`);

const consoles = ["feeds", "mail", "analytics", "tracker"];

function consoleTasks(pkg: string) {
  const id = `@shepherdjerred/${pkg}#`;
  const local = ["build", "test:ci", "test:browser"].map((task) => id + task);
  if (pkg === "tracker")
    local.push("@shepherdjerred/errors#test:ci", id + "test:e2e");
  const source = [id + "generate", id + "build:library", ...temporalTests];
  if (pkg === "analytics" || pkg === "tracker")
    source.push("@shepherdjerred/ops-clients#build");
  if (pkg === "mail")
    source.push(
      "@shepherdjerred/media#build:library",
      "@shepherdjerred/errors#build:library",
    );
  return { id, local, source };
}

test.each(consoles)(
  "%s keeps Temporal checks warm after browser edits only",
  async (pkg) => {
    const root = await fixture();
    try {
      // Hub and Errors test Tracker's client routes separately from the
      // server contracts that Temporal uses.
      for (const name of [
        ...consoles,
        "alert-dashboard",
        "errors",
        "media",
        "delivery",
        "ops-clients",
        "toolkit",
        "temporal",
      ]) {
        for (const file of ["package.json", "turbo.json"]) {
          const relative = `packages/${name}/${file}`;
          await Bun.write(
            path.join(root, relative),
            Bun.file(path.join(repository, relative)),
          );
        }
      }
      const { id, local, source } = consoleTasks(pkg);
      const snapshot = () =>
        hashes(root, [
          "build",
          "test:ci",
          id + "test:browser",
          "@shepherdjerred/tracker#test:e2e",
        ]);
      let before = snapshot();
      for (const key of [...local, ...source])
        expect(before[key], key).toBeDefined();
      for (const file of [
        "src/client/router.tsx",
        "src/client/board/board.tsx",
        "index.html",
        "vite.config.ts",
        "Dockerfile",
        "prisma/schema.prisma",
        "src/shared/contract.ts",
      ]) {
        await Bun.write(path.join(root, "packages", pkg, file), "changed\n");
        const after = snapshot();
        for (const key of [...local, ...source])
          expect(after[key], key).toBeDefined();
        if (pkg === "tracker" && file.startsWith("src/client/")) {
          const hub = "@shepherdjerred/alert-dashboard#test:ci";
          expect(after[hub], hub).toBeDefined();
          expect(after[hub], file).not.toBe(before[hub]);
        }
        for (const key of local)
          expect(after[key], `${file}: ${key}`).not.toBe(before[key]);
        const shared =
          file.startsWith("prisma/") || file.startsWith("src/shared/");
        for (const key of source) {
          expect(after[key] !== before[key], `${file}: ${key}`).toBe(shared);
        }
        before = after;
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

test("Toolkit CLI edits preserve source consumers while shared inputs still invalidate them", async () => {
  const root = await fixture();
  try {
    const cli = "@shepherdjerred/toolkit#build";
    const consumers = [
      ...temporalGroups.map((group) => `@shepherdjerred/temporal#${group}`),
      "@shepherdjerred/agents#build",
      "homelab#build",
    ];
    for (const pkg of ["toolkit", "agents", "homelab", "temporal"]) {
      const folder = `packages/${pkg}`;
      await Bun.write(
        path.join(root, folder, "turbo.json"),
        Bun.file(path.join(repository, folder, "turbo.json")),
      );
      await Bun.write(
        path.join(root, folder, "package.json"),
        JSON.stringify({
          name: pkg === "homelab" ? pkg : `@shepherdjerred/${pkg}`,
          scripts:
            pkg === "temporal"
              ? Object.fromEntries(
                  temporalGroups.map((group) => [group, "true"]),
                )
              : { build: "true" },
          dependencies:
            pkg === "toolkit"
              ? {}
              : {
                  "@shepherdjerred/toolkit": "workspace:*",
                  "@shepherdjerred/delivery": "workspace:*",
                },
        }),
      );
    }
    const selection = ["build", "test:ci"];
    const before = hashes(root, selection);
    for (const key of [cli, ...consumers])
      expect(before[key], key).toBeDefined();
    const edit = async (file: string) => {
      await Bun.write(path.join(root, file), "export const version = 2;\n");
      const after = hashes(root, selection);
      for (const key of [cli, ...consumers])
        expect(after[key], key).toBeDefined();
      return after;
    };
    const merge = await edit("packages/toolkit/src/lib/merge/train-failure.ts");
    expect(merge[cli]).not.toBe(before[cli]);
    for (const key of consumers) expect(merge[key], key).toBe(before[key]);
    const shared = await edit("packages/toolkit/src/lib/credentials.ts");
    for (const key of [cli, ...consumers])
      expect(shared[key], key).not.toBe(merge[key]);
    const help = await edit("packages/toolkit/src/commands/agent/help.ts");
    for (const key of consumers) expect(help[key], key).not.toBe(shared[key]);
    const other = await edit("packages/delivery/src/shared/contract.ts");
    for (const key of consumers) expect(other[key], key).not.toBe(help[key]);
    expect(other[cli]).toBe(help[cli]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

const temporalTests = temporalGroups.map(
  (group) => `@shepherdjerred/temporal#${group}`,
);
const temporalRuntime = "@shepherdjerred/temporal#test:extended:runtime";
const toolkitConsumers = [
  "@shepherdjerred/toolkit#build:library",
  "@shepherdjerred/toolkit#test:ci:core",
];

async function checkConsoleInputs(
  root: string,
  pkg: "artifacts" | "errors" | "flags" | "media",
  snapshot: () => ReturnType<typeof hashes>,
  baseline: ReturnType<typeof hashes>,
) {
  const isolated = [
    "Dockerfile",
    "src/client/main.tsx",
    "index.html",
    "vite.config.ts",
  ];
  if (pkg === "flags") isolated.push("src/client/styles.css");
  const id = `@shepherdjerred/${pkg}#`;
  const browser =
    pkg === "errors" || pkg === "flags" ? "test:browser" : "test:e2e";
  const local = ["build", "test:ci", browser].map((task) => `${id}${task}`);
  const library = [`${id}generate`, `${id}build:library`, ...temporalTests];
  if (pkg !== "media") library.push(...toolkitConsumers);
  if (pkg === "flags")
    library.push(
      "@shepherdjerred/alert-dashboard#build",
      "@shepherdjerred/experiments#build",
    );
  // The runtime sandbox serves Media's built client.
  if (pkg === "media") local.push(temporalRuntime);
  const keys = [...local, ...library];
  for (const key of keys) expect(baseline[key], key).toBeDefined();
  let before = baseline;
  for (const file of [
    ...isolated,
    pkg === "flags" ? "src/trpc-contract.ts" : "src/shared/contract.ts",
    "prisma/schema.prisma",
  ]) {
    const relative = `packages/${pkg}/${file}`;
    await Bun.write(path.join(root, relative), "export const version = 2;\n");
    const after = snapshot();
    for (const key of keys) {
      const label = `${key} after ${relative}`;
      expect(after[key], label).toBeDefined();
      if (isolated.includes(file) && library.includes(key))
        expect(after[key], label).toBe(before[key]);
      else expect(after[key], label).not.toBe(before[key]);
    }
    before = after;
  }
  return before;
}

test("Artifacts, Delivery, Errors, Flags and Media keep source consumers warm only for changes outside their libraries", async () => {
  const root = await fixture();
  try {
    for (const pkg of [
      "alert-dashboard",
      "artifacts",
      "delivery",
      "errors",
      "experiments",
      "flags",
      "media",
      "mc-harness",
      "toolkit",
      "temporal",
    ])
      for (const file of ["package.json", "turbo.json"]) {
        const relative = `packages/${pkg}/${file}`;
        await Bun.write(
          path.join(root, relative),
          Bun.file(path.join(repository, relative)),
        );
      }
    const build = "@shepherdjerred/delivery#build";
    const generate = "@shepherdjerred/delivery#generate";
    const consumers = [
      "@shepherdjerred/delivery#build:library",
      "@shepherdjerred/root-scripts#build",
      "@shepherdjerred/mc-harness#build",
      ...toolkitConsumers,
      ...temporalTests,
    ];
    const snapshot = () => {
      const result = hashes(root, [
        "build",
        "test:ci",
        "@shepherdjerred/artifacts#test:e2e",
        "@shepherdjerred/errors#test:browser",
        "@shepherdjerred/flags#test:browser",
        "@shepherdjerred/media#test:e2e",
        temporalRuntime,
      ]);
      for (const key of [build, generate, ...consumers])
        expect(result[key], key).toBeDefined();
      return result;
    };
    let before = snapshot();
    for (const file of [
      "src/client/components/confirm-dialog.tsx",
      "src/shared/contract.ts",
      "prisma/schema.prisma",
      "registrations/v2/example/prod/recipe.json",
    ]) {
      await Bun.write(
        path.join(root, "packages/delivery", file),
        "export const version = 2;\n",
      );
      const after = snapshot();
      expect(after[build], file).not.toBe(before[build]);
      if (file.startsWith("src/client/"))
        expect(after[generate]).toBe(before[generate]);
      if (file === "prisma/schema.prisma")
        expect(after[generate]).not.toBe(before[generate]);
      for (const key of consumers) {
        if (file.startsWith("src/client/"))
          expect(after[key], key).toBe(before[key]);
        else expect(after[key], `${key} after ${file}`).not.toBe(before[key]);
      }
      before = after;
    }
    before = await checkConsoleInputs(root, "artifacts", snapshot, before);
    before = await checkConsoleInputs(root, "errors", snapshot, before);
    before = await checkConsoleInputs(root, "flags", snapshot, before);
    await checkConsoleInputs(root, "media", snapshot, before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("Hub client changes keep Temporal suites warm while contract changes reach them", async () => {
  const root = await fixture();
  try {
    for (const name of ["alert-dashboard", "temporal"]) {
      for (const file of ["package.json", "turbo.json"]) {
        const target = path.join("packages", name, file);
        await Bun.write(
          path.join(root, target),
          Bun.file(path.join(repository, target)),
        );
      }
    }
    const hub = "@shepherdjerred/alert-dashboard#";
    const consumers = [
      `${hub}generate`,
      `${hub}build:library`,
      ...temporalTests,
    ];
    const full = [
      `${hub}build`,
      `${hub}test:ci`,
      `${hub}test:e2e`,
      `${hub}test:e2e:home`,
      "@shepherdjerred/temporal#typecheck",
      "@shepherdjerred/temporal#lint",
    ];
    const snapshot = () => hashes(root, [...full, ...temporalTests]);
    let before = snapshot();
    const browserOnly = [
      "src/client/home-page.tsx",
      "src/client/periodic-table/periodic-table-section.tsx",
      "index.html",
      "vite.config.ts",
      "Dockerfile",
    ];
    for (const file of [
      ...browserOnly,
      "src/shared/trpc-contract.ts",
      "src/server/trpc.ts",
      "prisma/schema.prisma",
    ]) {
      await Bun.write(
        path.join(root, "packages/alert-dashboard", file),
        "changed\n",
      );
      const after = snapshot();
      for (const key of [...full, ...consumers]) {
        const context = `${key} after ${file}`;
        expect(before[key], context).toBeDefined();
        expect(after[key], context).toBeDefined();
        if (browserOnly.includes(file) && consumers.includes(key))
          expect(after[key], context).toBe(before[key]);
        else expect(after[key], context).not.toBe(before[key]);
      }
      before = after;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test.each(["scripts/ci/publish-delivery.ts"])(
  "CLI-only publication input %s preserves consumer hashes while root validation still invalidates",
  async (file) => {
    const root = await fixture();
    try {
      const before = hashes(root);
      await Bun.write(path.join(root, file), '{"version":2}\n');
      const after = hashes(root);
      expect(before["consumer#test"]).toBeDefined();
      expect(after["consumer#test"]).toBe(before["consumer#test"]);
      expect(after["@shepherdjerred/root-scripts#test"]).not.toBe(
        before["@shepherdjerred/root-scripts#test"],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("exported helpers and their exact artifact ownership inputs invalidate the consumer", async () => {
  const root = await fixture();
  try {
    let before = hashes(root);
    for (const file of [
      "scripts/lib/run.ts",
      "scripts/lib/sites/indexnow.ts",
      "scripts/lib/ci/ci-object-store-retry.ts",
      "scripts/lib/e2e/e2e-port.ts",
      ...launcherInputs,
      "packages/s3-signed-request/src/index.ts",
      "packages/delivery/src/shared/contract.ts",
      "packages/ops-model/src/catalog.ts",
      "packages/version-catalog/src/image-registry.ts",
      "ci/scripts/images/image-targets.ts",
    ]) {
      await Bun.write(path.join(root, file), "export const version = 2;\n");
      const after = hashes(root);
      expect(after["consumer#test"]).not.toBe(before["consumer#test"]);
      before = after;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  // Repeated Turbo invocations can take more than 5 s on a loaded runner.
}, 30_000);

test("unrelated scripts configuration keeps an independent generator consumer warm", async () => {
  const root = await fixture();
  try {
    await Bun.write(
      path.join(root, "packages/independent/package.json"),
      JSON.stringify({
        name: "independent",
        scripts: { generate: "true", test: "true" },
      }),
    );
    const selection = ["test", "--filter=independent"];
    const config = path.join(root, "scripts/turbo.json");
    await using ci = await verifyToolchain(repository);
    const run = () => turbo(root, "run", ci, selection);
    expect(run()).toContain("independent:test: cache miss");
    await Bun.write(
      config,
      (await Bun.file(config).text()) + "\n// unrelated script gate\n",
    );
    expect(run()).toContain("independent:test: cache hit");
    ci.environment["VERIFY_PRISMA_ENGINES_SHA256"] = "changed";
    expect(run()).toContain("independent:test: cache miss");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("root commands leave generator consumers warm while the Prisma prerequisite still runs", async () => {
  const root = await fixture();
  try {
    const manifest = path.join(root, "package.json");
    const config = path.join(root, "turbo.json");
    const engine = path.join(
      root,
      "packages/script-kit/src/ensure-prisma-engines.ts",
    );
    const lock = path.join(root, "bun.lock");
    const lockfile = JSON.stringify({
      lockfileVersion: 1,
      workspaces: {},
      packages: {},
    });
    await Bun.write(lock, lockfile);
    // A cache hit replays stdout. Count actual executions on disk instead.
    const runs = Bun.file(path.join(root, "engine-runs"));
    await Bun.write(
      engine,
      'import { appendFileSync } from "node:fs"; appendFileSync(new URL("../../../engine-runs", import.meta.url), "x");\n',
    );
    turbo(root, "run");
    expect(await runs.text()).toBe("x");
    const pkg = z
      .looseObject({ name: z.string() })
      .parse(await Bun.file(manifest).json());
    await Bun.write(
      manifest,
      JSON.stringify({ ...pkg, scripts: { "check:other": "true" } }),
    );
    await Bun.write(
      config,
      (await Bun.file(config).text()) + "\n// unrelated root policy\n",
    );
    const second = turbo(root, "run");
    expect(second).toContain("consumer:test: cache hit");
    expect(await runs.text()).toBe("xx");
    const key = "@shepherdjerred/script-kit#ensure-prisma-engines";
    let before = hashes(root);
    expect(before[key]).toBeDefined();
    for (const file of [engine, lock]) {
      await Bun.write(file, (await Bun.file(file).text()) + "\n");
      const after = hashes(root);
      expect(after[key]).not.toBe(before[key]);
      expect(after["consumer#test"]).not.toBe(before["consumer#test"]);
      before = after;
    }
    // Exercise the generated task definition and the real Turbo cache with
    // an unchanged engine graph, then with a different resolution digest.
    await using ci = await verifyToolchain(repository);
    turbo(root, "run", ci);
    await Bun.write(lock, lockfile + "\n\n");
    expect(turbo(root, "run", ci)).toContain("consumer:test: cache hit");
    expect(await runs.text()).toBe("xxxx");
    ci.environment["VERIFY_PRISMA_ENGINES_SHA256"] = "changed";
    expect(turbo(root, "run", ci)).toContain("consumer:test: cache miss");
    expect(await runs.text()).toBe("xxxxx");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("Scout theme generation follows its tokens independently of Prisma setup", async () => {
  const root = await fixture();
  try {
    const directory = path.join(root, "packages/consumer");
    const config = "packages/scout-for-lol/packages/design-system/turbo.json";
    await Bun.write(
      path.join(directory, "turbo.json"),
      Bun.file(path.join(repository, config)),
    );
    const tokens = path.join(directory, "tokens/themes.json");
    await Bun.write(tokens, '{"version":1}\n');
    const engine = "@shepherdjerred/script-kit#ensure-prisma-engines";
    const key = "consumer#generate";
    const before = hashes(root);
    expect(before[key]).toBeDefined();
    expect(before[engine]).toBeDefined();
    const helper = path.join(
      root,
      "packages/script-kit/src/ensure-prisma-engines.ts",
    );
    await Bun.write(helper, "export const version = 2;\n");
    const after = hashes(root);
    expect(after[engine]).not.toBe(before[engine]);
    expect(after[key]).toBe(before[key]);
    await Bun.write(tokens, '{"version":2}\n');
    expect(hashes(root)[key]).not.toBe(after[key]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test.each([
  "scripts/ci/publish-delivery.ts",
  "scripts/lib/gates/contract-tests.ts",
  "scripts/lib/sites/build.ts",
  "scripts/lib/ci/task-diagnostics.ts",
])(
  "private change to %s revalidates scripts and restores a cached consumer output",
  async (file) => {
    const root = await fixture();
    try {
      const key = "@shepherdjerred/root-scripts#test";
      const before = hashes(root);
      expect(before[key]).toBeDefined();
      turbo(root, "run");
      const proof = path.join(root, "packages/consumer/results/proof.txt");
      expect(await Bun.file(proof).text()).toBe("executed");
      await rm(proof);
      await Bun.write(path.join(root, file), "export const version = 2;\n");
      expect(hashes(root)[key]).not.toBe(before[key]);
      const result = turbo(root, "run");
      expect(result).toContain("consumer:test: cache hit");
      expect(await Bun.file(proof).text()).toBe("executed");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
