import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noReExports } from "./no-re-exports.ts";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const tmp = mkdtempSync(path.join(os.tmpdir(), "oxlint-no-re-exports-"));
const [pkgExact, pkgSrc, pkgWild] = ["exact", "src-entry", "wild"].map((d) =>
  path.join(tmp, d),
);
mkdirSync(path.join(pkgExact ?? "", "src"), { recursive: true });
mkdirSync(path.join(pkgSrc ?? "", "src", "workflows"), { recursive: true });
mkdirSync(path.join(pkgWild ?? "", "src"), { recursive: true });
writeFileSync(
  path.join(pkgExact ?? "", "package.json"),
  JSON.stringify({
    name: "@t/exact",
    exports: { ".": "./src/index.ts" },
    dependencies: { "@t/int": "workspace:*" },
  }),
);
writeFileSync(
  path.join(pkgSrc ?? "", "package.json"),
  JSON.stringify({
    name: "@t/src",
    exports: { ".": "./dist/index.js" },
    sourceEntryPoints: ["src/workflows/index.ts"],
  }),
);
writeFileSync(
  path.join(pkgWild ?? "", "package.json"),
  JSON.stringify({ name: "@t/wild", exports: { "./*": "./src/*" } }),
);
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

type Opts = {
  entryPoint?: boolean;
  allowExportAll?: boolean;
  aliases?: boolean;
};
const bad = (
  code: string,
  messageId:
    | "noExportAll"
    | "noExportNamed"
    | "noReExportImported"
    | "aliasNamespaceMember"
    | "aliasQualifiedType"
    | "aliasDestructure"
    | "aliasIdentityCall"
    | "aliasIdentityType"
    | "aliasEmptySubclass"
    | "passThroughWrapper",
  extra?: { filename?: string; options?: [Opts] },
) => ({ code, errors: [{ messageId }], ...extra });

const ruleTester = new RuleTester({
  languageOptions: { parserOptions: { projectService: false } },
});

ruleTester.run("no-re-exports", noReExports, {
  valid: [
    ...[
      `export function myFunction() { return 42; }`,
      `export type MyType = { id: string; };`,
      `import { type T } from "./o"; export type MyType = T & { x: string };`,
      `import { type T } from "./o"; export type MyType = Array<T>;`,
      `export interface MyInterface { id: string; }`,
      `export const myConst = "value";`,
      `import { something } from "./o"; const x = something();`,
      `import { ENDPOINT } from "./cfg.ts"; export const url = ENDPOINT.url;`,
      `import * as ns from "./a.ts"; export const y = ns.make().value;`,
      `import * as ns from "./a.ts"; export const y = ns.config.url;`,
      `import { create } from "./c.ts"; export function f() { return create<R>(); }`,
      `import { open } from "./d.ts"; export function f(p = ":m:") { return open(p); }`,
      `import { run } from "./r.ts"; export function f(a: A) { run(a); return run(a); }`,
      `import { Base } from "./e.ts"; export class M extends Base { readonly c = "m"; }`,
    ].map((code) => ({ code })),
    {
      filename: path.join(pkgExact ?? "", "src", "select.ts"),
      code: `import * as P from "@radix-ui/react-select"; export const G = P.Group;`,
    },
    { code: `export { a, b } from "./x.ts";`, options: [{ entryPoint: true }] },
    {
      code: `export type { T } from "./x.ts";`,
      options: [{ entryPoint: true }],
    },
    {
      code: `import { a } from "./x.ts"; export { a };`,
      options: [{ entryPoint: true }],
    },
    {
      code: `export * from "./a.ts";`,
      options: [{ entryPoint: true, allowExportAll: true }],
    },
    {
      code: `import * as ns from "./a.ts"; export const X = ns.X;`,
      options: [{ aliases: false }],
    },
    {
      filename: path.join(pkgExact ?? "", "src", "index.ts"),
      code: `export { a } from "./a.ts";`,
    },
    {
      filename: path.join(pkgSrc ?? "", "src", "workflows", "index.ts"),
      code: `export { a } from "./a.ts";`,
    },
  ],
  invalid: [
    bad(`export * from "./other-module";`, "noExportAll"),
    bad(`export { myFunction } from "./other-module";`, "noExportNamed"),
    bad(
      `import { myFunction } from "./other"; export { myFunction };`,
      "noReExportImported",
    ),
    bad(`export type { MyType } from "./other-module";`, "noExportNamed"),
    bad(
      `import { myFunction } from "./other"; export const reexported = myFunction;`,
      "noReExportImported",
    ),
    {
      code: `import { a, b } from "./other"; export const x = a; export const y = b;`,
      errors: [
        { messageId: "noReExportImported" },
        { messageId: "noReExportImported" },
      ],
    },
    bad(
      `import { type T } from "./other"; export type MyType = T;`,
      "noReExportImported",
    ),
    bad(
      `import { T } from "./other"; export type MyType = T;`,
      "noReExportImported",
    ),
    bad(
      `import * as ns from "./a.ts"; export const X = ns.X;`,
      "aliasNamespaceMember",
    ),
    bad(
      `import * as ns from "@t/int"; export const X = ns.X;`,
      "aliasNamespaceMember",
      {
        filename: path.join(pkgExact ?? "", "src", "other.ts"),
      },
    ),
    bad(
      `import * as ns from "./a.ts"; export type T = ns.T;`,
      "aliasQualifiedType",
    ),
    bad(`export type T = import("./a.ts").T;`, "aliasQualifiedType"),
    bad(
      `import * as a from "./a.ts"; import * as b from "./b.ts"; export const { x, y } = { ...a, ...b };`,
      "aliasDestructure",
    ),
    bad(
      `import { I } from "./a.ts"; const id = <T>(v: T): T => v; export const O = id(I);`,
      "aliasIdentityCall",
    ),
    bad(
      `import type { I } from "./a.ts"; type Id<T> = { [K in keyof T]: T[K] }; export type O = Id<I>;`,
      "aliasIdentityType",
    ),
    bad(
      `import type { I } from "./a.ts"; type Id<T> = Parameters<(v: T) => void>[0]; export type O = Id<I>;`,
      "aliasIdentityType",
    ),
    bad(
      `import { InnerError } from "./a.ts"; export class OuterError extends InnerError {}`,
      "aliasEmptySubclass",
    ),
    bad(
      `import { inner } from "./a.ts"; export const outer = (): Promise<void> => inner();`,
      "passThroughWrapper",
    ),
    bad(
      `import { inner } from "./a.ts"; export function outer(...a: Parameters<typeof inner>) { return inner(...a); }`,
      "passThroughWrapper",
    ),
    bad(
      `import { inner } from "./a.ts"; export async function outer(a: A, b: B) { return await inner(a, b); }`,
      "passThroughWrapper",
    ),
    bad(
      `import * as ns from "./a.ts"; export const X = ns.X;`,
      "aliasNamespaceMember",
      { options: [{ entryPoint: true }] },
    ),
    bad(`export * from "./a.ts";`, "noExportAll", {
      options: [{ entryPoint: true }],
    }),
    bad(`export { a } from "./a.ts";`, "noExportNamed", {
      filename: path.join(pkgWild ?? "", "src", "index.ts"),
    }),
  ],
});
