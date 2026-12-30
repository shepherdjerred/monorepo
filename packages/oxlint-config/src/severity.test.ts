import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { DummyRuleMap } from "oxlint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { astroJsxA11yRules } from "./configs/accessibility.js";
import { coreRules, jsPluginBaseRules } from "./configs/base-rules.js";
import { reactRules } from "./configs/react.js";
import { typescriptRules } from "./configs/typescript-rules.js";
import { recommended } from "./index.js";

/** The rules whose setting is `warn`, however it is spelled. */
function warnings(rules: DummyRuleMap): string[] {
  return Object.entries(rules)
    .filter(([, setting]) => {
      const severity = Array.isArray(setting) ? setting[0] : setting;
      return severity === "warn" || severity === 1;
    })
    .map(([rule]) => rule);
}

describe("preset severities", () => {
  it("finds a warning in every spelling", () => {
    expect(
      warnings({ a: "warn", b: ["warn", {}], c: 1, d: "error", e: "off" }),
    ).toEqual(["a", "b", "c"]);
  });

  it("sets no rule to warn", () => {
    const config = recommended({
      react: true,
      accessibility: true,
      customRules: {
        noDtoNaming: true,
        structuredLogging: true,
        noShadcnThemeTokens: true,
      },
    });
    const ruleMaps = [
      config.rules ?? {},
      ...(config.overrides ?? []).map((override) => override.rules ?? {}),
      astroJsxA11yRules,
    ];
    expect(ruleMaps.flatMap((rules) => warnings(rules))).toEqual([]);
  });
});

const localRequire = createRequire(import.meta.url);
const packageRoot = path.join(import.meta.dirname, "..");

/** One violation of each rule that moved from `warn` to `error`. */
const SEEDED: readonly [rule: string, file: string, source: string][] = [
  [
    "regexp/confusing-quantifier",
    "a.ts",
    "export const re = /(?:a?b*|c)+/u;\n",
  ],
  ["regexp/no-empty-alternative", "a.ts", "export const re = /(?:a|b|)c/u;\n"],
  [
    "regexp/no-lazy-ends",
    "a.ts",
    "export const found = /ab*?/u.test('abbb');\n",
  ],
  [
    "regexp/no-potentially-useless-backreference",
    "a.ts",
    "export const re = /(?:(a)|b)\\1/u;\n",
  ],
  [
    "regexp/no-useless-flag",
    "a.ts",
    'export const found = "abc".replace(/abc/m, "");\n',
  ],
  [
    "regexp/optimal-lookaround-quantifier",
    "a.ts",
    "export const re = /(?=ab+)/u;\n",
  ],
  [
    "react/no-danger",
    "a.tsx",
    'export function A() {\n  return <div dangerouslySetInnerHTML={{ __html: "" }} />;\n}\n',
  ],
  [
    "typescript/strict-boolean-expressions",
    "a.ts",
    'export function a(name?: string): string {\n  return name ? name : "";\n}\n',
  ],
];

const presetRules: DummyRuleMap = {
  ...jsPluginBaseRules,
  ...reactRules,
  ...typescriptRules,
};

describe("the rules that were warnings fail a seeded violation", () => {
  let root = "";

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "oxlint-severity-"));
    await writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, jsx: "preserve", noEmit: true },
      }),
    );
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it.each(SEEDED)(
    "%s",
    async (rule, file, source) => {
      await writeFile(path.join(root, file), source);
      // Only the rule under test, at the severity the preset gives it.
      await writeFile(
        path.join(root, ".oxlintrc.json"),
        JSON.stringify({
          plugins: ["typescript", "react"],
          jsPlugins: [
            {
              name: "regexp",
              specifier: localRequire.resolve("eslint-plugin-regexp"),
            },
          ],
          categories: { correctness: "off" },
          rules: { [rule]: presetRules[rule] },
        }),
      );
      const bin = path.join(packageRoot, "node_modules", ".bin");
      // oxlint finds its type-aware backend on PATH.
      const { stdout, status } = spawnSync(
        path.join(bin, "oxlint"),
        ["--type-aware", "-f", "json", file],
        {
          cwd: root,
          env: {
            ...process.env,
            PATH: [bin, process.env.PATH].join(path.delimiter),
          },
          encoding: "utf8",
          windowsHide: true,
        },
      );
      const [plugin, name] = rule.split("/");
      expect(stdout).toContain(`"code": "${plugin ?? ""}(${name ?? ""})"`);
      expect(stdout).toContain('"severity": "error"');
      expect(status).toBe(1);
    },
    60_000,
  );

  it("rejects node:child_process via no-restricted-imports", async () => {
    const file = "child-process.ts";
    await writeFile(
      path.join(root, file),
      'import { spawn } from "node:child_process";\nexport const run = spawn;\n',
    );
    await writeFile(
      path.join(root, ".oxlintrc.json"),
      JSON.stringify({
        categories: { correctness: "off" },
        rules: { "no-restricted-imports": coreRules["no-restricted-imports"] },
      }),
    );
    const bin = path.join(packageRoot, "node_modules", ".bin");
    const { stdout, status } = spawnSync(
      path.join(bin, "oxlint"),
      ["-f", "json", file],
      {
        cwd: root,
        env: {
          ...process.env,
          PATH: [bin, process.env.PATH].join(path.delimiter),
        },
        encoding: "utf8",
        windowsHide: true,
      },
    );
    expect(stdout).toContain('"code": "eslint(no-restricted-imports)"');
    expect(stdout).toContain('"severity": "error"');
    expect(stdout).toContain("Bun.spawn()");
    expect(status).toBe(1);
  });
});
