import { readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const packageRoot = path.resolve(import.meta.dirname, "..");
const repositoryRoot = path.resolve(packageRoot, "..", "..");
/** A nested workspace with its own task hashes. */
const nestedWorkspace = "src/cdk8s/";
const sourceReadBatchSize = 64;
const openAiDesiredStateInput = "src/tofu/openai/desired-state.json";

/**
 * homelab's transit build task hashes only scripts/** and top-level src
 * modules plus the Discord credential contract, the desired state the
 * platform model reads and the reviewed promotion policy (turbo.json). Its
 * dependents inherit that hash through ^build, so any additional input needs
 * coverage.
 */
const DESIRED_STATE_INPUTS = new Set([
  "src/tofu/discord/desired-state.json",
  "src/tofu/provider-versions.json",
  "src/tofu/anthropic-federation/desired-state.json",
  "src/tofu/google/desired-state.json",
  openAiDesiredStateInput,
]);

function insideBuildInputs(relativePath: string): boolean {
  return (
    relativePath.startsWith("scripts/") ||
    DESIRED_STATE_INPUTS.has(relativePath) ||
    relativePath === "src/talos/seccomp/promotion-policy.json" ||
    (relativePath.startsWith("src/") &&
      !relativePath.slice("src/".length).includes("/"))
  );
}

const IMPORT =
  /(?:import|export)[^'"]*?from\s*['"](?<from>[^'"]+)['"]|import\(\s*['"](?<dynamic>[^'"]+)['"]\s*\)/gu;
// `@shepherdjerred/homelab/cdk8s` aliases the nested cdk8s workspace.
const SELF = /^(?:@shepherdjerred\/)?homelab\/(?!cdk8s\/)/u;

function specifiers(text: string): string[] {
  return [...text.matchAll(IMPORT)].flatMap((match) => {
    const specifier = match.groups?.["from"] ?? match.groups?.["dynamic"];
    return specifier === undefined ? [] : [specifier];
  });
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
        .map((file) => Bun.file(file).text()),
    );
    for (const text of texts) {
      if (!text.includes("homelab/")) continue;
      for (const specifier of specifiers(text)) {
        if (SELF.test(specifier)) {
          modulePaths.add(path.join(packageRoot, specifier.replace(SELF, "")));
        }
      }
    }
  }
  return Promise.all([...modulePaths].map((modulePath) => resolve(modulePath)));
}

/** The homelab modules one module imports, resolved to files. */
async function moduleImports(module: string): Promise<string[]> {
  if (!/\.tsx?$/u.test(module)) return [];
  const imports: string[] = [];
  for (const specifier of specifiers(await Bun.file(module).text())) {
    if (specifier.startsWith(".")) {
      imports.push(
        await resolve(path.resolve(path.dirname(module), specifier)),
      );
    } else if (SELF.test(specifier)) {
      imports.push(
        await resolve(path.join(packageRoot, specifier.replace(SELF, ""))),
      );
    }
  }
  return imports;
}

describe("homelab build inputs", () => {
  it("hashes the reviewed promotion policy and platform inputs consumed by CDK", async () => {
    const configuration = z
      .object({
        tasks: z.object({ build: z.object({ inputs: z.array(z.string()) }) }),
      })
      .parse(
        Bun.JSONC.parse(
          await Bun.file(path.join(packageRoot, "turbo.json")).text(),
        ),
      );
    expect(configuration.tasks.build.inputs).toContain(
      "src/talos/seccomp/promotion-policy.json",
    );
    expect(configuration.tasks.build.inputs).toContain(
      "src/tofu/provider-versions.json",
    );
    expect(configuration.tasks.build.inputs).toContain(openAiDesiredStateInput);
  });

  it("cover every homelab module its dependents load", async () => {
    const dependents = await dependentDirectories();
    expect(dependents.length).toBeGreaterThan(0);
    const pending = await importedModules(dependents);
    expect(pending.length).toBeGreaterThan(0);

    const visited = new Set<string>();
    const outside = new Set<string>();
    for (
      let module = pending.pop();
      module !== undefined;
      module = pending.pop()
    ) {
      if (visited.has(module)) continue;
      visited.add(module);
      const relative = path.relative(packageRoot, module);
      // Other workspaces, including the nested cdk8s one, hash themselves.
      if (relative.startsWith("..") || relative.startsWith(nestedWorkspace)) {
        continue;
      }
      if (!insideBuildInputs(relative)) outside.add(relative);
      pending.push(...(await moduleImports(module)));
    }
    expect([...outside]).toEqual([]);
  });
});
