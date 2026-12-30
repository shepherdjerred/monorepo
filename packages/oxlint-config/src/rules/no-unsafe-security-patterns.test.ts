import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noUnsafeSecurityPatterns } from "./no-unsafe-security-patterns.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester();

ruleTester.run("no-unsafe-security-patterns", noUnsafeSecurityPatterns, {
  valid: [
    // Safe subprocess calls
    {
      code: 'Bun.spawnSync(["git", "status"]);',
      filename: "src/app.ts",
    },
    {
      code: String.raw`Bun.spawn(["sh", "-c", 'printf "%s\n" "$1"', "_", value]);`,
      filename: "src/app.ts",
    },
    {
      code: 'Bun.spawn(["bash", "-c", "echo static"]);',
      filename: "src/app.ts",
    },
    // Restrictive file modes and bitmasks
    {
      code: "mkdir(dir, { mode: 0o755 });",
      filename: "src/app.ts",
    },
    {
      code: "const masked = stat.mode & 0o777;",
      filename: "src/app.ts",
    },
    // Safe tagged-template Prisma raw SQL
    {
      code: "await prisma.$executeRaw`SELECT 1`;",
      filename: "src/db.ts",
    },
    {
      code: "await prisma.$queryRaw`SELECT * FROM users WHERE id = ${id}`;",
      filename: "src/db.ts",
    },
    // Unsafe raw SQL allowed in test files and test fixtures
    {
      code: 'await prisma.$executeRawUnsafe("TRUNCATE users");',
      filename: "src/db.test.ts",
    },
    {
      code: 'await prisma.$queryRawUnsafe("SELECT 1");',
      filename: "src/testing/fixture.ts",
    },
    {
      code: 'await prisma.$executeRawUnsafe("DROP TABLE t");',
      filename: "integration/write-cases.ts",
    },
    // Safe DOM updates and reading innerHTML
    {
      code: "el.textContent = value;",
      filename: "src/view.ts",
    },
    {
      code: "const snapshot = el.innerHTML;",
      filename: "src/view.ts",
    },
  ],
  invalid: [
    // 1. execSync
    {
      code: 'execSync("ls -la");',
      filename: "src/run.ts",
      errors: [{ messageId: "noExecSync" }],
    },
    {
      code: 'childProcess.execSync("ls -la");',
      filename: "src/run.ts",
      errors: [{ messageId: "noExecSync" }],
    },
    // 2. Interpolated sh/bash -c
    {
      code: 'Bun.spawn(["sh", "-c", `command -v ${name}`]);',
      filename: "src/run.ts",
      errors: [{ messageId: "noInterpolatedShellCommand" }],
    },
    {
      code: 'Bun.spawn(["sh", "-c", String.raw`printf "%s" "${pid}" > "${file}"`]);',
      filename: "src/run.ts",
      errors: [{ messageId: "noInterpolatedShellCommand" }],
    },
    {
      code: 'Bun.spawn(["bash", "-c", "rm -rf " + dir]);',
      filename: "src/run.ts",
      errors: [{ messageId: "noInterpolatedShellCommand" }],
    },
    // 3. mode: 0o777
    {
      code: "mkdir(dir, { mode: 0o777 });",
      filename: "src/fs.ts",
      errors: [{ messageId: "noWorldWritableMode" }],
    },
    {
      code: 'mkdir(dir, { mode: "0777" });',
      filename: "src/fs.ts",
      errors: [{ messageId: "noWorldWritableMode" }],
    },
    // 4. $queryRawUnsafe / $executeRawUnsafe in non-test code
    {
      code: 'await prisma.$queryRawUnsafe("SELECT * FROM users");',
      filename: "src/db.ts",
      errors: [
        { messageId: "noUnsafeRawSql", data: { method: "$queryRawUnsafe" } },
      ],
    },
    {
      code: 'await tx.$executeRawUnsafe("DELETE FROM users");',
      filename: "src/db.ts",
      errors: [
        { messageId: "noUnsafeRawSql", data: { method: "$executeRawUnsafe" } },
      ],
    },
    // 5. .innerHTML / .outerHTML assignments
    {
      code: "el.innerHTML = markup;",
      filename: "src/view.ts",
      errors: [
        { messageId: "noInnerHtmlAssignment", data: { property: "innerHTML" } },
      ],
    },
    {
      code: "el.outerHTML = markup;",
      filename: "src/view.ts",
      errors: [
        { messageId: "noInnerHtmlAssignment", data: { property: "outerHTML" } },
      ],
    },
  ],
});
