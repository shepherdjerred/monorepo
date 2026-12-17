import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { requireWindowsHide } from "./require-windows-hide.ts";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: false,
    },
  },
});

ruleTester.run("require-windows-hide", requireWindowsHide, {
  valid: [
    {
      code: `Bun.spawn(["docker", "ps"], { stdout: "pipe", windowsHide: true });`,
    },
    {
      code: `Bun.spawnSync(["git", "status"], { windowsHide: true });`,
    },
    {
      code: `Bun.spawn({ cmd: ["bun", "run", "index.ts"], windowsHide: true });`,
    },
    {
      code: `Bun.spawn(["git", "status"], { ...baseOptions, windowsHide: true });`,
    },
    {
      code: `import { spawn } from "node:child_process"; spawn("bun", ["run", "x.ts"], { detached: true, windowsHide: true });`,
    },
    {
      code: `import { spawnSync } from "node:child_process"; spawnSync("git", { windowsHide: true });`,
    },
    {
      code: `import * as cp from "node:child_process"; cp.execFile("git", ["status"], { windowsHide: true }, () => {});`,
    },
    {
      code: `import { execSync } from "node:child_process"; execSync("echo hi", { windowsHide: true });`,
    },
    {
      // Unrelated RegExp.exec or custom spawn must not trigger
      code: `const m = /foo/.exec("foo"); custom.spawn(["echo"]);`,
    },
  ],
  invalid: [
    {
      code: `Bun.spawn(["docker", "ps"]);`,
      output: `Bun.spawn(["docker", "ps"], { windowsHide: true });`,
      errors: [{ messageId: "missingWindowsHide" }],
    },
    {
      code: `Bun.spawnSync(["git", "status"], { stdout: "pipe" });`,
      output: `Bun.spawnSync(["git", "status"], { stdout: "pipe", windowsHide: true });`,
      errors: [{ messageId: "missingWindowsHide" }],
    },
    {
      code: `Bun.spawn({ cmd: ["git", "status"] });`,
      output: `Bun.spawn({ cmd: ["git", "status"], windowsHide: true });`,
      errors: [{ messageId: "missingWindowsHide" }],
    },
    {
      code: `Bun.spawn(["git", "status"], { ...baseOptions });`,
      output: `Bun.spawn(["git", "status"], { ...baseOptions, windowsHide: true });`,
      errors: [{ messageId: "missingWindowsHide" }],
    },
    {
      code: `Bun.spawn(["git", "status"], { windowsHide: false });`,
      errors: [{ messageId: "explicitWindowsHideFalse" }],
    },
    {
      code: `Bun.spawn(["git", "status"], opts);`,
      errors: [{ messageId: "nonLiteralOptions" }],
    },
    {
      code: `import { spawn } from "node:child_process"; spawn("bun", ["run", "x.ts"], { detached: true });`,
      output: `import { spawn } from "node:child_process"; spawn("bun", ["run", "x.ts"], { detached: true, windowsHide: true });`,
      errors: [{ messageId: "missingWindowsHide" }],
    },
    {
      code: `import { spawn as run } from "node:child_process"; run("bun", ["run", "x.ts"]);`,
      output: `import { spawn as run } from "node:child_process"; run("bun", ["run", "x.ts"], { windowsHide: true });`,
      errors: [{ messageId: "missingWindowsHide" }],
    },
    {
      code: `import * as cp from "node:child_process"; cp.execFile("git", ["status"], () => {});`,
      output: `import * as cp from "node:child_process"; cp.execFile("git", ["status"], { windowsHide: true }, () => {});`,
      errors: [{ messageId: "missingWindowsHide" }],
    },
    {
      code: `import { execSync } from "node:child_process"; execSync("echo hi");`,
      output: `import { execSync } from "node:child_process"; execSync("echo hi", { windowsHide: true });`,
      errors: [{ messageId: "missingWindowsHide" }],
    },
  ],
});
