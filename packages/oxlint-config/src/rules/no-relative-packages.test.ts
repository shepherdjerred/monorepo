import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noRelativePackages } from "./no-relative-packages.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "oxlint-rel-pkg-"));
const pkgA = path.join(tmpRoot, "packages", "pkg-a");
const pkgB = path.join(tmpRoot, "packages", "pkg-b");
mkdirSync(path.join(pkgA, "src", "sub"), { recursive: true });
mkdirSync(path.join(pkgB, "src"), { recursive: true });
writeFileSync(
  path.join(pkgA, "package.json"),
  JSON.stringify({ name: "pkg-a" }),
);
writeFileSync(
  path.join(pkgB, "package.json"),
  JSON.stringify({ name: "pkg-b" }),
);
writeFileSync(path.join(pkgA, "src", "local.ts"), "export const a = 1;");
writeFileSync(path.join(pkgB, "src", "other.ts"), "export const b = 2;");

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

const ruleTester = new RuleTester();

ruleTester.run("no-relative-packages", noRelativePackages, {
  valid: [
    {
      filename: path.join(pkgA, "src", "sub", "file.ts"),
      code: 'import { a } from "../local.ts";',
    },
    {
      filename: path.join(pkgA, "src", "sub", "file.ts"),
      code: 'import { b } from "pkg-b";',
    },
  ],
  invalid: [
    {
      filename: path.join(pkgA, "src", "sub", "file.ts"),
      code: 'import { b } from "../../../pkg-b/src/other.ts";',
      errors: [{ messageId: "relativePackageImport" }],
    },
    {
      filename: path.join(pkgA, "src", "file.ts"),
      code: 'export { b } from "../../pkg-b/src/other.ts";',
      errors: [{ messageId: "relativePackageImport" }],
    },
  ],
});
