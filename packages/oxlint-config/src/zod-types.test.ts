import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkZodTypes } from "./zod-types.js";

describe("checkZodTypes (custom-rules/no-redundant-zod-parse)", () => {
  const tmpDirs: string[] = [];

  function createFixtureProject(files: Record<string, string>): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "oxlint-zod-"));
    tmpDirs.push(dir);
    mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          noEmit: true,
        },
        include: ["src/**/*"],
      }),
    );
    // Minimal inline Zod type stub so fixture does not depend on node_modules resolution in /tmp.
    writeFileSync(
      path.join(dir, "src", "zod-stub.ts"),
      `export type ZodType<T> = {
  parse: (input: unknown) => T;
  safeParse: (input: unknown) => { success: boolean; data?: T };
  min: (n: number) => ZodType<T>;
};
export declare const StringSchema: ZodType<string>;
export declare const BrandedIdSchema: ZodType<string & { readonly __brand: "Id" }>;
export declare const StrictObjectSchema: {
  parse: (input: unknown) => { id: string };
} & { readonly _marker: "ZodObject<..., $strict>" };
`,
    );
    for (const [relPath, content] of Object.entries(files)) {
      writeFileSync(path.join(dir, relPath), content);
    }
    return dir;
  }

  afterEach(() => {
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  it("flags redundant .parse() when argument type already matches schema output", async () => {
    const dir = createFixtureProject({
      "src/example.ts": `import { StringSchema } from "./zod-stub.ts";
export function run(value: string): string {
  return StringSchema.parse(value);
}
`,
    });

    const diagnostics = await checkZodTypes({ cwd: dir });
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      filename: "src/example.ts",
      line: 3,
      severity: "error",
      code: "custom-rules/no-redundant-zod-parse",
    });
    expect(diagnostics[0]?.message).toContain("'value'");
    expect(diagnostics[0]?.message).toContain("'string'");
  });

  it("allows parsing unknown/any values and branded refinements", async () => {
    const dir = createFixtureProject({
      "src/valid.ts": `import { StringSchema, BrandedIdSchema } from "./zod-stub.ts";
export function parseUnknown(raw: unknown): string {
  return StringSchema.parse(raw);
}
export function parseBrand(raw: string) {
  return BrandedIdSchema.parse(raw);
}
`,
    });

    const diagnostics = await checkZodTypes({ cwd: dir });
    expect(diagnostics).toEqual([]);
  });

  it("exempts safeParse().success ? [parse(x)] : [] conditional pattern", async () => {
    const dir = createFixtureProject({
      "src/cond.ts": `import { StringSchema } from "./zod-stub.ts";
export function maybeParse(value: string): string[] {
  return StringSchema.safeParse(value).success ? [StringSchema.parse(value)] : [];
}
`,
    });

    const diagnostics = await checkZodTypes({ cwd: dir });
    expect(diagnostics).toEqual([]);
  });

  it("respects inline disable directives", async () => {
    const oxlintTag = ["oxlint", "disable", "next", "line"].join("-");
    const eslintTag = ["eslint", "disable", "next", "line"].join("-");
    const oxlintDirective = `// ${oxlintTag} custom-rules/no-redundant-zod-parse -- runtime check`;
    const eslintDirective = `// ${eslintTag} custom-rules/no-redundant-zod-parse -- legacy directive`;
    const dir = createFixtureProject({
      "src/disabled.ts": `import { StringSchema } from "./zod-stub.ts";
export function run(value: string): string {
  ${oxlintDirective}
  const a = StringSchema.parse(value);
  ${eslintDirective}
  const b = StringSchema.parse(a);
  return b;
}
`,
    });

    const diagnostics = await checkZodTypes({ cwd: dir });
    expect(diagnostics).toEqual([]);
  });

  it("allows parsing typed values against schemas with runtime constraints (.min/.refine/$strict)", async () => {
    const dir = createFixtureProject({
      "src/constrained.ts": `import { StringSchema, StrictObjectSchema } from "./zod-stub.ts";
const NonEmptySchema = StringSchema.min(1);
export function validate(value: string, obj: { id: string }) {
  const a = NonEmptySchema.parse(value);
  const b = StrictObjectSchema.parse(obj);
  return { a, b };
}
`,
    });

    const diagnostics = await checkZodTypes({ cwd: dir });
    expect(diagnostics).toEqual([]);
  });

  it("enforces TypeChecker-backed custom-rules/zod-schema-naming including helper-returned schemas", async () => {
    const dir = createFixtureProject({
      "src/helpers.ts": `import { StringSchema, type ZodType } from "./zod-stub.ts";
export function makeValidator(): ZodType<string> {
  return StringSchema;
}
export function makePlainConfig(): { kind: string } {
  return { kind: "json" };
}
`,
      "src/naming.ts": `import { makeValidator, makePlainConfig } from "./helpers.ts";
export const badZodSchema = makeValidator();
export const GoodZodSchema = makeValidator();
export const BadPlainSchema = makePlainConfig();
export const goodPlainSchema = makePlainConfig();
`,
    });

    const diagnostics = await checkZodTypes({ cwd: dir });
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]).toMatchObject({
      filename: "src/naming.ts",
      line: 2,
      code: "custom-rules/zod-schema-naming",
    });
    expect(diagnostics[0]?.message).toContain("PascalCase");
    expect(diagnostics[1]).toMatchObject({
      filename: "src/naming.ts",
      line: 4,
      code: "custom-rules/zod-schema-naming",
    });
    expect(diagnostics[1]?.message).toContain("camelCase");
  });
});
