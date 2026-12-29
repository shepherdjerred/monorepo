import { readdir } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const packageRoot = path.resolve(import.meta.dirname, "..");
const repositoryRoot = path.resolve(packageRoot, "..", "..");
const nestedWorkspace = "src/cdk8s/";
const sourceReadBatchSize = 64;
const openAiDesiredStateInput = "src/tofu/openai/desired-state.json";

function relativeToPackage(file: string): string {
  return path.relative(packageRoot, file).split(path.sep).join("/");
}

const TaskSchema = z.object({ inputs: z.array(z.string()) });

async function taskInputs(root: string) {
  const config = z.object({
    tasks: z.object({ build: TaskSchema, generate: TaskSchema }),
  });
  return config.parse(
    Bun.JSONC.parse(await Bun.file(path.join(root, "turbo.json")).text()),
  ).tasks;
}

async function cdkTasks() {
  const config = z.object({
    tasks: z.object({
      build: TaskSchema,
      typecheck: TaskSchema,
      test: TaskSchema,
      "test:ci:argo-applications": TaskSchema,
      "test:ci:resources": TaskSchema,
      "test:ci:core": TaskSchema,
    }),
  });
  const file = path.join(packageRoot, nestedWorkspace, "turbo.json");
  return config.parse(Bun.JSONC.parse(await Bun.file(file).text())).tasks;
}

function matchesInputs(inputs: readonly string[]) {
  const included: Bun.Glob[] = [];
  const excluded: Bun.Glob[] = [];
  for (const pattern of inputs) {
    if (pattern.startsWith("!")) excluded.push(new Bun.Glob(pattern.slice(1)));
    else
      included.push(
        new Bun.Glob(pattern === "$TURBO_DEFAULT$" ? "**" : pattern),
      );
  }
  return (file: string) =>
    included.some((glob) => glob.match(file)) &&
    !excluded.some((glob) => glob.match(file));
}

async function generateInputs(inputs: readonly string[]) {
  const root = await taskInputs(repositoryRoot);
  return matchesInputs(
    inputs.flatMap((pattern) =>
      pattern === "$TURBO_EXTENDS$" ? root.generate.inputs : [pattern],
    ),
  );
}

function homelabPath(specifier: string): string | undefined {
  const local = specifier
    .replace(/^(?:@shepherdjerred\/homelab\/cdk8s|#cdk8s)\//u, nestedWorkspace)
    .replace(/^(?:@shepherdjerred\/)?homelab\//u, "")
    .replace(/^#scripts\//u, "scripts/")
    .replace(/^#tofu\//u, "src/tofu/");
  return local === specifier ? undefined : local;
}

function specifiers(text: string): string[] {
  // preProcessFile misses namespace re-exports.
  return [
    ...ts
      .preProcessFile(text, true, true)
      .importedFiles.map((file) => file.fileName),
    ...[
      ...text.matchAll(
        /\bexport\s+(?:type\s+)?\*\s+as\s+[\w$]+\s+from\s*["']([^"']+)["']/gu,
      ),
    ].map((match) => match[1] ?? ""),
  ];
}

async function resolve(base: string): Promise<string> {
  for (const candidate of [base, `${base}.ts`, path.join(base, "index.ts")]) {
    if (await Bun.file(candidate).exists()) return candidate;
  }
  throw new Error(`unresolvable module ${base}`);
}

async function dependentDirectories(): Promise<string[]> {
  const RootSchema = z.object({ workspaces: z.array(z.string()) });
  const PackageSchema = z.object({
    dependencies: z.record(z.string(), z.string()).optional(),
    devDependencies: z.record(z.string(), z.string()).optional(),
  });
  const root = RootSchema.parse(
    await Bun.file(path.join(repositoryRoot, "package.json")).json(),
  );
  const dependents: string[] = [];
  for (const directory of root.workspaces) {
    const manifest = PackageSchema.parse(
      await Bun.file(
        path.join(repositoryRoot, directory, "package.json"),
      ).json(),
    );
    if (
      manifest.dependencies?.["homelab"] !== undefined ||
      manifest.devDependencies?.["homelab"] !== undefined
    ) {
      dependents.push(path.join(repositoryRoot, directory));
    }
  }
  return dependents;
}

async function listTypeScriptFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  const subdirectories: string[] = [];
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      subdirectories.push(fullPath);
    } else if (entry.isFile() && /\.tsx?$/u.test(entry.name)) {
      files.push(fullPath);
    }
  }
  const nested = await Promise.all(
    subdirectories.map((subdirectory) => listTypeScriptFiles(subdirectory)),
  );
  return [...files, ...nested.flat()];
}

function directImports(file: string, text: string): string[] {
  if (!text.includes("homelab/")) return [];
  const fromCdk = relativeToPackage(file).startsWith(nestedWorkspace);
  return specifiers(text).flatMap((specifier) => {
    if (!specifier.includes("homelab/")) return [];
    if (specifier.startsWith(".")) {
      const target = path.resolve(path.dirname(file), specifier);
      return !fromCdk && relativeToPackage(target).startsWith(nestedWorkspace)
        ? [target]
        : [];
    }
    const local = homelabPath(specifier);
    // CDK8s already hashes its own modules.
    if (local === undefined || (fromCdk && local.startsWith(nestedWorkspace)))
      return [];
    return [path.join(packageRoot, local)];
  });
}

/** The homelab modules a dependent workspace imports directly. */
async function importedModules(
  directories: readonly string[],
): Promise<string[]> {
  const filesByDirectory = await Promise.all(
    directories.map((directory) => listTypeScriptFiles(directory)),
  );
  const files = filesByDirectory.flat();
  const modulePaths = new Set<string>();
  // Limit in-flight reads while scanning thousands of files, including generated bindings.
  for (let start = 0; start < files.length; start += sourceReadBatchSize) {
    const texts = await Promise.all(
      files
        .slice(start, start + sourceReadBatchSize)
        .map(async (file) => ({ file, text: await Bun.file(file).text() })),
    );
    for (const { file, text } of texts) {
      for (const imported of directImports(file, text))
        modulePaths.add(imported);
    }
  }
  return Promise.all([...modulePaths].map((modulePath) => resolve(modulePath)));
}

/** The homelab modules one module imports, resolved to files. */
async function moduleImports(module: string): Promise<string[]> {
  if (!/\.tsx?$/u.test(module)) return [];
  const imports: string[] = [];
  const text = await Bun.file(module).text();
  // Also follow assets opened with a URL relative to a chart module.
  if (relativeToPackage(module).startsWith(nestedWorkspace)) {
    for (const [, file] of text.matchAll(
      /new URL\(\s*["']([^"']+)["'],\s*import\.meta\.url\s*(?:,\s*)?\)/gu,
    )) {
      if (file !== undefined)
        imports.push(await resolve(path.resolve(path.dirname(module), file)));
    }
  }
  for (const specifier of specifiers(text)) {
    const local = homelabPath(specifier);
    if (specifier.startsWith(".")) {
      imports.push(
        await resolve(path.resolve(path.dirname(module), specifier)),
      );
    } else if (local !== undefined) {
      imports.push(await resolve(path.join(packageRoot, local)));
    }
  }
  return imports;
}

describe("homelab build inputs", () => {
  it("hashes the reviewed promotion policy and platform inputs consumed by CDK", async () => {
    const { build, generate } = await taskInputs(packageRoot);
    expect(build.inputs).toContain("src/talos/seccomp/promotion-policy.json");
    expect(build.inputs).toContain("src/tofu/provider-versions.json");
    expect(build.inputs).toContain(openAiDesiredStateInput);
    expect(generate.inputs).toContain("$TURBO_EXTENDS$");
  });

  it("hashes the Go files that the Velero chart test reads by path", async () => {
    const tasks = await cdkTasks();
    for (const task of [tasks.test, tasks["test:ci:argo-applications"]]) {
      for (const file of ["object_store.go", "age_stream.go"]) {
        expect(task.inputs).toContain(
          `$TURBO_ROOT$/packages/homelab/images/velero-plugin/${file}`,
        );
      }
    }
  });

  it("follows literal dynamic imports into CDK8s across workspace boundaries", () => {
    const from = path.join(repositoryRoot, "packages/temporal/src/example.ts");
    const module = "src/cdk8s/src/resources/scout/workflow-worker.ts";
    for (const prefix of ["homelab/", "../../homelab/"]) {
      expect(directImports(from, `await import("${prefix}${module}")`)).toEqual(
        [path.join(packageRoot, module)],
      );
    }
  });

  it("covers the homelab modules loaded by dependents and the Temporal chart", async () => {
    const dependents = await dependentDirectories();
    expect(dependents.length).toBeGreaterThan(0);
    const pending = await importedModules(dependents);
    expect(pending.length).toBeGreaterThan(0);
    // Temporal worker-hosts.test.ts launches this chart via bun -e.
    pending.push(
      path.join(
        packageRoot,
        nestedWorkspace,
        "src/cdk8s-charts/platform/temporal.ts",
      ),
    );
    const { build, generate } = await taskInputs(packageRoot);
    const insideBuild = matchesInputs(build.inputs);
    const insideGenerate = await generateInputs(generate.inputs);

    const visited = new Set<string>();
    const outside = new Set<string>();
    for (
      let module = pending.pop();
      module !== undefined;
      module = pending.pop()
    ) {
      if (visited.has(module)) continue;
      visited.add(module);
      const relative = relativeToPackage(module);
      if (relative.startsWith("..")) continue;
      const covered = relative.startsWith(nestedWorkspace)
        ? insideGenerate
        : insideBuild;
      if (!covered(relative)) outside.add(relative);
      pending.push(...(await moduleImports(module)));
    }
    expect([...outside]).toEqual([]);
    expect([...visited].map((file) => relativeToPackage(file))).toEqual(
      expect.arrayContaining([
        "src/cdk8s/scripts/onepassword/audit-consumption.ts",
        "src/cdk8s/src/resources/scout/topology.ts",
        "src/cdk8s/src/resources/llm-gateway/public-ca.pem",
      ]),
    );
  });

  it("keeps isolated role definitions in CDK8s without invalidating Temporal", async () => {
    const { generate } = await taskInputs(packageRoot);
    const transit = await generateInputs(generate.inputs);
    const cdk = await cdkTasks();
    const chartInputs = [
      cdk.build,
      cdk.typecheck,
      cdk["test:ci:argo-applications"],
      cdk["test:ci:resources"],
      cdk["test:ci:core"],
    ].map((task) => matchesInputs(task.inputs));
    for (const resource of [
      "scout/activity-worker.ts",
      "scout/gateway.ts",
      "scout/index.ts",
      "scout/workflow-worker.ts",
      "media/application/api.ts",
      "media/application/index.ts",
      "media/application/network-policy.ts",
      "media/application/workers.ts",
    ]) {
      const file = `src/resources/${resource}`;
      expect(transit(nestedWorkspace + file), file).toBe(false);
      for (const matches of chartInputs) expect(matches(file), file).toBe(true);
    }
    for (const adjacent of [
      "scout/probes.ts",
      "media/application/environment.ts",
      "scout/config.json",
    ]) {
      expect(
        transit(`${nestedWorkspace}src/resources/${adjacent}`),
        adjacent,
      ).toBe(true);
    }
  });
});
