import path from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";
import { z } from "zod";

const root = path.resolve(import.meta.dir, "..");
const scriptOnly = [
  "@shepherdjerred/llm-models",
  "@shepherdjerred/llm-runtime",
];
const strings = z.record(z.string(), z.string());

function stringValue(node: ts.Node | undefined): string | undefined {
  return node !== undefined && ts.isStringLiteralLike(node)
    ? node.text
    : undefined;
}

function modulePath(node: ts.Node, file: string): string | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return stringValue(node.moduleSpecifier);
  if (ts.isExternalModuleReference(node)) return stringValue(node.expression);
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return stringValue(node.argument.literal);
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  if (
    callee.kind !== ts.SyntaxKind.ImportKeyword &&
    !(ts.isIdentifier(callee) && callee.text === "require")
  )
    return undefined;
  const argument = stringValue(node.arguments[0]);
  if (argument === undefined)
    throw new Error(`Computed import in ${file} needs a build input`);
  return argument;
}

function references(file: string, text: string): string[] {
  const result: string[] = [];
  function visit(node: ts.Node): void {
    const specifier = modulePath(node, file);
    if (specifier !== undefined) result.push(specifier);
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  return result;
}

test("data's transit build keeps every workspace except the script-only LLM dependencies", async () => {
  const { dependencies, devDependencies } = z
    .object({ dependencies: strings, devDependencies: strings })
    .parse(await Bun.file(path.join(root, "package.json")).json());
  const { tasks } = z
    .object({
      tasks: z.object({ build: z.object({ dependsOn: z.array(z.string()) }) }),
    })
    .parse(
      Bun.JSONC.parse(await Bun.file(path.join(root, "turbo.json")).text()),
    );
  const required = Object.entries({ ...dependencies, ...devDependencies })
    .filter(
      ([name, range]) =>
        range.startsWith("workspace:") && !scriptOnly.includes(name),
    )
    .map(([name]) => `${name}#build`);
  expect(tasks.build.dependsOn.toSorted()).toEqual(required.toSorted());
});

async function entryPoints(): Promise<Set<string>> {
  const manifest = z
    .object({
      exports: strings,
      scripts: z.object({ generate: z.string(), build: z.string().optional() }),
    })
    .parse(await Bun.file(path.join(root, "package.json")).json());
  expect(
    manifest.scripts.build,
    "Recheck dependencies before adding a build",
  ).toBeUndefined();
  const files = new Set<string>();
  for (const target of Object.values(manifest.exports)) {
    if (!target.includes("*")) {
      files.add(path.resolve(root, target));
      continue;
    }
    // ./src/* exposes deep modules even if the package barrel never imports them.
    expect(target).toBe("./src/*");
    for (const file of new Bun.Glob(
      "src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
    ).scanSync({ cwd: root })) {
      if (!/\.(?:test|spec)\./u.test(file)) files.add(path.join(root, file));
    }
  }
  for (const step of manifest.scripts.generate.split(" && ")) {
    const script = /^bun run (scripts\/\S+\.ts)\b/u.exec(step)?.[1];
    if (script === undefined)
      throw new Error(`Review the generator's dependency inputs for ${step}`);
    files.add(path.resolve(root, script));
  }

  return files;
}

function resolveLocal(file: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".") && !specifier.startsWith("#"))
    return undefined;
  if (specifier.endsWith(".json")) return undefined;
  const resolved = Bun.resolveSync(specifier, path.dirname(file));
  if (!resolved.startsWith(root + path.sep))
    throw new Error(
      `Review the cross-package import of ${specifier} from ${file}`,
    );
  return resolved.endsWith(".json") ? undefined : resolved;
}

test("deep exports, riot-patch and local generators cannot reach an omitted LLM dependency", async () => {
  const files = await entryPoints();
  const violations: string[] = [];
  for (const file of files) {
    for (const specifier of references(file, await Bun.file(file).text())) {
      if (
        scriptOnly.some(
          (name) => specifier === name || specifier.startsWith(`${name}/`),
        )
      ) {
        violations.push(
          `${path.relative(root, file)} imports ${specifier} outside the transit build`,
        );
      }
      const local = resolveLocal(file, specifier);
      if (local !== undefined) files.add(local);
    }
  }
  expect(violations).toEqual([]);
});
