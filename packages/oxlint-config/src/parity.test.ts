import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { spawnOxlintProcess } from "./astro-shadow.js";
import { recommended } from "./index.js";
import { astroJsxA11yRules, jsxA11yRules } from "./configs/accessibility.js";
import { coreRules } from "./configs/base-rules.js";
import { importRules } from "./configs/import-rules.js";
import { reactRules } from "./configs/react.js";
import { typescriptRules } from "./configs/typescript-rules.js";
import { unicornExtraRules, unicornRules } from "./configs/unicorn-rules.js";

/**
 * Exact active rule set from `@typescript-eslint/eslint-plugin` v8.74
 * `strictTypeChecked` + `stylisticTypeChecked` (96 rules, excluding rules
 * intentionally overridden or delegated to TypeScript).
 */
const STRICT_AND_STYLISTIC_TYPE_CHECKED_RULES = [
  "typescript/adjacent-overload-signatures",
  "typescript/array-type",
  "typescript/await-thenable",
  "typescript/ban-ts-comment",
  "typescript/ban-tslint-comment",
  "typescript/class-literal-property-style",
  "typescript/consistent-generic-constructors",
  "typescript/consistent-indexed-object-style",
  "typescript/consistent-type-assertions",
  "typescript/consistent-type-definitions",
  "typescript/dot-notation",
  "typescript/no-array-delete",
  "typescript/no-base-to-string",
  "typescript/no-confusing-non-null-assertion",
  "typescript/no-confusing-void-expression",
  "typescript/no-deprecated",
  "typescript/no-duplicate-enum-values",
  "typescript/no-duplicate-type-constituents",
  "typescript/no-dynamic-delete",
  "typescript/no-empty-object-type",
  "typescript/no-explicit-any",
  "typescript/no-extra-non-null-assertion",
  "typescript/no-extraneous-class",
  "typescript/no-floating-promises",
  "typescript/no-for-in-array",
  "typescript/no-generated-empty-object-type",
  "typescript/no-implied-eval",
  "typescript/no-inferrable-types",
  "typescript/no-invalid-void-type",
  "typescript/no-meaningless-void-operator",
  "typescript/no-misused-new",
  "typescript/no-misused-promises",
  "typescript/no-misused-spread",
  "typescript/no-mixed-enums",
  "typescript/no-namespace",
  "typescript/no-non-null-asserted-nullish-coalescing",
  "typescript/no-non-null-asserted-optional-chain",
  "typescript/no-non-null-assertion",
  "typescript/no-redundant-type-constituents",
  "typescript/no-require-imports",
  "typescript/no-this-alias",
  "typescript/no-unnecessary-boolean-literal-compare",
  "typescript/no-unnecessary-condition",
  "typescript/no-unnecessary-template-expression",
  "typescript/no-unnecessary-type-arguments",
  "typescript/no-unnecessary-type-assertion",
  "typescript/no-unnecessary-type-constraint",
  "typescript/no-unnecessary-type-conversion",
  "typescript/no-unnecessary-type-parameters",
  "typescript/no-unsafe-argument",
  "typescript/no-unsafe-assignment",
  "typescript/no-unsafe-call",
  "typescript/no-unsafe-class-instance-assignment",
  "typescript/no-unsafe-declaration-merging",
  "typescript/no-unsafe-enum-assignment",
  "typescript/no-unsafe-enum-comparison",
  "typescript/no-unsafe-function-type",
  "typescript/no-unsafe-member-access",
  "typescript/no-unsafe-return",
  "typescript/no-unsafe-unary-minus",
  "typescript/no-useless-default-assignment",
  "typescript/no-wrapper-object-types",
  "typescript/non-nullable-type-assertion-style",
  "typescript/only-throw-error",
  "typescript/prefer-as-const",
  "typescript/prefer-find",
  "typescript/prefer-for-of",
  "typescript/prefer-function-type",
  "typescript/prefer-includes",
  "typescript/prefer-literal-enum-member",
  "typescript/prefer-namespace-keyword",
  "typescript/prefer-nullish-coalescing",
  "typescript/prefer-optional-chain",
  "typescript/prefer-promise-reject-errors",
  "typescript/prefer-reduce-type-parameter",
  "typescript/prefer-regexp-exec",
  "typescript/prefer-return-this-type",
  "typescript/prefer-string-starts-ends-with",
  "typescript/related-getter-setter-pairs",
  "typescript/require-await",
  "typescript/restrict-plus-operands",
  "typescript/restrict-template-expressions",
  "typescript/return-await",
  "typescript/triple-slash-reference",
  "typescript/unbound-method",
  "typescript/unified-signatures",
  "typescript/use-unknown-in-catch-callback-variable",
] as const;

async function runRecommendedOxlint(
  fileName: string,
  source: string,
  extraRules?: Record<string, "error" | "warn" | "off">,
): Promise<{ exitCode: number; output: string }> {
  const config = recommended({
    typeAware: false,
    ...(extraRules === undefined ? {} : { rules: extraRules }),
  });
  const localRequire = createRequire(import.meta.url);
  const pkgDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const oxlintJsBin = path.resolve(
    path.dirname(localRequire.resolve("oxlint/package.json")),
    "bin",
    "oxlint",
  );
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "oxlint-parity-"));
  try {
    const configPath = path.join(tmpDir, ".oxlintrc.json");
    const targetPath = path.join(tmpDir, fileName);
    mkdirSync(path.dirname(targetPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(targetPath, source);
    const result = await spawnOxlintProcess({
      oxlintJsBin,
      oxlintConfigBinDir: path.join(pkgDir, "node_modules", ".bin"),
      args: ["-c", configPath, targetPath],
      cwd: tmpDir,
      mode: "capture",
    });
    return {
      exitCode: result.exitCode,
      output: `${result.stdout}\n${result.stderr}`,
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe("ESLint parity regression pins", () => {
  it("enables 100% of strictTypeChecked + stylisticTypeChecked TypeScript rules", () => {
    const missing = STRICT_AND_STYLISTIC_TYPE_CHECKED_RULES.filter(
      (rule) => !(rule in typescriptRules) || typescriptRules[rule] === "off",
    );
    expect(missing).toEqual([]);
  });

  it("enables all 34 jsx-a11y rules on Astro, and all but the two ratcheted ones on JSX", () => {
    expect(Object.keys(astroJsxA11yRules).length).toBeGreaterThanOrEqual(34);
    expect(
      Object.keys(astroJsxA11yRules).filter((rule) => !(rule in jsxA11yRules)),
    ).toEqual(["jsx-a11y/media-has-caption", "jsx-a11y/no-autofocus"]);
    for (const rule of [
      "jsx-a11y/anchor-has-content",
      "jsx-a11y/aria-activedescendant-has-tabindex",
      "jsx-a11y/autocomplete-valid",
      "jsx-a11y/click-events-have-key-events",
      "jsx-a11y/control-has-associated-label",
      "jsx-a11y/interactive-supports-focus",
      "jsx-a11y/lang",
      "jsx-a11y/no-aria-hidden-on-focusable",
      "jsx-a11y/no-interactive-element-to-noninteractive-role",
      "jsx-a11y/no-noninteractive-element-interactions",
      "jsx-a11y/no-noninteractive-element-to-interactive-role",
      "jsx-a11y/no-static-element-interactions",
      "jsx-a11y/role-has-required-aria-props",
      "jsx-a11y/role-supports-aria-props",
      "jsx-a11y/scope",
    ]) {
      expect(jsxA11yRules[rule]).toBe("error");
    }
  });

  it("enables React 19 Compiler and strict correctness rules", () => {
    for (const rule of [
      "react/button-has-type",
      "react/iframe-missing-sandbox",
      "react/immutability",
      "react/jsx-no-duplicate-props",
      "react/jsx-no-script-url",
      "react/jsx-props-no-spread-multi",
      "react/no-array-index-key",
      "react/no-deriving-state-in-effects",
      "react/no-unstable-nested-components",
      "react/purity",
      "react/set-state-in-effect",
      "react/set-state-in-render",
      "react/static-components",
    ]) {
      expect(reactRules[rule]).toBe("error");
    }
  });

  it("enables all 9 native import parity rules plus strict cycle/mutability rules", () => {
    expect(importRules["import/no-duplicates"]).toBe("error");
    expect(importRules["import/no-cycle"]).toBe("error");
    expect(importRules["import/no-mutable-exports"]).toBe("error");
    expect(Object.keys(importRules).length).toBeGreaterThanOrEqual(11);
  });

  it("enables strict typed TypeScript and eqeqeq upgrades", () => {
    expect(coreRules.eqeqeq).toEqual(["error", "always", { null: "ignore" }]);
    expect(typescriptRules["typescript/consistent-type-exports"]).toBe("error");
    expect(typescriptRules["typescript/no-import-type-side-effects"]).toBe(
      "error",
    );
    expect(typescriptRules["typescript/no-unsafe-type-assertion"]).toBe(
      "error",
    );
    expect(typescriptRules["typescript/strict-void-return"]).toBe("error");
  });

  it("enables native + unicorn-extra rules for 100% reviewed Unicorn parity", () => {
    expect(unicornRules["unicorn/prefer-dom-node-dataset"]).toBe("error");
    expect(unicornRules["unicorn/no-useless-iterator-to-array"]).toBe("error");
    expect(Object.keys(unicornExtraRules)).toHaveLength(6);
  });

  it("allows interface declaration merging in ambient .d.ts files while requiring type elsewhere", () => {
    expect(typescriptRules["typescript/consistent-type-definitions"]).toEqual([
      "error",
      "type",
    ]);
    const config = recommended();
    const dtsOverride = config.overrides?.find((entry) =>
      entry.files.includes("**/*.d.ts"),
    );
    expect(dtsOverride?.rules?.["typescript/consistent-type-definitions"]).toBe(
      "off",
    );
  });

  it("enables vitest/expect-expect as error and rejects assertionless tests", async () => {
    const config = recommended({ typeAware: false });
    const vitestEntry = config.overrides?.find((entry) =>
      entry.plugins?.includes("vitest"),
    );
    expect(vitestEntry?.rules?.["vitest/expect-expect"]).toEqual([
      "error",
      {
        assertFunctionNames: [
          "expect",
          "expect*",
          "expect.*",
          "assert",
          "assert*",
          "assert.*",
          "verify*",
          "check*",
        ],
      },
    ]);
    const { exitCode, output } = await runRecommendedOxlint(
      "bad.test.ts",
      'import { it } from "vitest";\nit("does nothing", () => {\n  1 + 1;\n});\n',
    );
    expect(exitCode).not.toBe(0);
    expect(output).toContain("vitest(expect-expect)");
  });
});

describe("Zero-baseline security lint gates", () => {
  it("enables custom-rules/no-unsafe-security-patterns and rejects seeded violations", async () => {
    const config = recommended({ typeAware: false });
    expect(config.rules?.["custom-rules/no-unsafe-security-patterns"]).toBe(
      "error",
    );
    const { exitCode, output } = await runRecommendedOxlint(
      "seeded-unsafe.ts",
      [
        "export async function seeded(",
        "  execSync: (cmd: string) => void,",
        "  mkdir: (p: string, opts: { mode: number }) => void,",
        "  prisma: { $queryRawUnsafe: (q: string) => Promise<unknown>; $executeRawUnsafe: (q: string) => Promise<unknown> },",
        "  el: { innerHTML: string; outerHTML: string },",
        "  name: string,",
        "): Promise<void> {",
        '  execSync("id");',
        '  const cmd = ["sh", "-c", `echo ${name}`];',
        '  mkdir("/tmp/x", { mode: 0o777 });',
        '  await prisma.$queryRawUnsafe("SELECT 1");',
        '  await prisma.$executeRawUnsafe("DELETE FROM t");',
        '  el.innerHTML = cmd.join("");',
        '  el.outerHTML = "";',
        "}",
        "",
      ].join("\n"),
    );
    expect(exitCode).not.toBe(0);
    expect(output).toContain("Do not call execSync()");
    expect(output).toContain(
      "Do not interpolate expressions into a shell `-c` command string.",
    );
    expect(output).toContain("Do not set `mode: 0o777`");
    expect(output).toContain("Do not call $queryRawUnsafe() in non-test code.");
    expect(output).toContain(
      "Do not call $executeRawUnsafe() in non-test code.",
    );
    expect(output).toContain("Do not assign to `.innerHTML`");
    expect(output).toContain("Do not assign to `.outerHTML`");
  });

  it("enables custom-rules/no-nondeterministic-domain and rejects seeded domain violations", async () => {
    expect(
      recommended({ typeAware: false }).rules?.[
        "custom-rules/no-nondeterministic-domain"
      ],
    ).toBe("error");
    const bad = await runRecommendedOxlint(
      "src/domain/seeded.ts",
      "export const f = () => [new Date(), Date.now(), Math.random()];\n",
    );
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toContain("Do not call zero-arg new Date()");
    expect(bad.output).toContain("Do not call Date.now()");
    expect(bad.output).toContain("Do not call Math.random()");
    const okDomain = await runRecommendedOxlint(
      "src/domain/ok.ts",
      "export const f = (ms: number) => new Date(ms);\n",
    );
    const okServer = await runRecommendedOxlint(
      "src/server/ok.ts",
      "export const f = () => [new Date(), Date.now(), Math.random()];\n",
    );
    expect([okDomain.exitCode, okServer.exitCode]).toEqual([0, 0]);
  });

  it("enables custom-rules/require-fetch-signal and rejects unbounded fetch() calls while accepting explicit signal", async () => {
    expect(
      recommended({ typeAware: false }).rules?.[
        "custom-rules/require-fetch-signal"
      ],
    ).toBe("error");
    const bad = await runRecommendedOxlint(
      "src/server/unbounded.ts",
      'export async function load(): Promise<Response> {\n  return await fetch("https://example.com");\n}\n',
    );
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toContain("custom-rules(require-fetch-signal)");
    const nullSignal = await runRecommendedOxlint(
      "src/server/null-signal.ts",
      'export async function load(): Promise<Response> {\n  return await fetch("https://example.com", { signal: null });\n}\n',
    );
    expect(nullSignal.exitCode).not.toBe(0);
    expect(nullSignal.output).toContain("custom-rules(require-fetch-signal)");
    const good = await runRecommendedOxlint(
      "src/server/bounded.ts",
      'export async function load(): Promise<Response> {\n  return await fetch("https://example.com", { signal: AbortSignal.timeout(5000) });\n}\n',
    );
    expect(good.exitCode).toBe(0);
  });

  it("rejects hardcoded infra hosts under custom-rules/no-hardcoded-infra-hosts and exempts ops-model/config", async () => {
    const rule = { "custom-rules/no-hardcoded-infra-hosts": "error" as const };
    const bad = await runRecommendedOxlint(
      "packages/delivery/src/server/client.ts",
      'export const URL = "https://hub.tailnet-1a49.ts.net/api";\n',
      rule,
    );
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toContain("custom-rules(no-hardcoded-infra-hosts)");
    const exempt = await runRecommendedOxlint(
      "packages/ops-model/src/services.ts",
      'export const URL = "https://hub.tailnet-1a49.ts.net/api";\n',
      rule,
    );
    expect(exempt.exitCode).toBe(0);
    const userinfo = await runRecommendedOxlint(
      "packages/delivery/src/server/dsn.ts",
      'export const DSN = "https://public@logging.sjer.red/2";\n',
      rule,
    );
    expect(userinfo.exitCode).not.toBe(0);
    expect(userinfo.output).toContain("custom-rules(no-hardcoded-infra-hosts)");
  });

  it("rejects unvalidated JSON.parse() and .json() under custom-rules/require-zod-at-json-boundary", async () => {
    const rule = {
      "custom-rules/require-zod-at-json-boundary": "error" as const,
    };
    const badParse = await runRecommendedOxlint(
      "src/server/unvalidated-parse.ts",
      "export function parse(raw: string): unknown {\n  return JSON.parse(raw);\n}\n",
      rule,
    );
    expect(badParse.exitCode).not.toBe(0);
    expect(badParse.output).toContain(
      "custom-rules(require-zod-at-json-boundary)",
    );
    const badResponse = await runRecommendedOxlint(
      "src/server/unvalidated-res.ts",
      "export async function load(res: Response): Promise<unknown> {\n  return await res.json();\n}\n",
      rule,
    );
    expect(badResponse.exitCode).not.toBe(0);
    expect(badResponse.output).toContain(
      "custom-rules(require-zod-at-json-boundary)",
    );
    const good = await runRecommendedOxlint(
      "src/server/validated.ts",
      [
        "export async function load(",
        "  raw: string,",
        "  res: Response,",
        "  schema: { parse: (v: unknown) => string },",
        "): Promise<[string, string]> {",
        "  const a = schema.parse(JSON.parse(raw));",
        "  const b: unknown = await res.json();",
        "  return [a, schema.parse(b)];",
        "}",
        "",
      ].join("\n"),
      rule,
    );
    expect(good.exitCode).toBe(0);
  });

  it("registers custom-rules/no-direct-env-access for probation enforcement and rejects seeded env reads", async () => {
    expect(
      recommended({ typeAware: false }).rules?.[
        "custom-rules/no-direct-env-access"
      ],
    ).toBeUndefined();
    const enable = { "custom-rules/no-direct-env-access": "error" as const };
    const bad = await runRecommendedOxlint(
      "src/server/handler.ts",
      [
        "export function readSecrets(): string[] {",
        "  const { TOKEN } = process.env;",
        '  return [process.env.API_KEY ?? "", Bun.env.SECRET ?? "", TOKEN ?? ""];',
        "}",
        "",
      ].join("\n"),
      enable,
    );
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toContain("custom-rules(no-direct-env-access)");
    expect(bad.output).toContain("Direct process.env access is disallowed");
    expect(bad.output).toContain("Direct Bun.env access is disallowed");

    const okNodeEnv = await runRecommendedOxlint(
      "src/server/handler.ts",
      'export const isProd = Bun.env.NODE_ENV === "production";\n',
      enable,
    );
    const okConfig = await runRecommendedOxlint(
      "src/config.ts",
      'export const apiKey = Bun.env.API_KEY ?? "";\n',
      enable,
    );
    expect([okNodeEnv.exitCode, okConfig.exitCode]).toEqual([0, 0]);
  });
});

describe("Graduated probation lint gates", () => {
  it("enables custom-rules/no-zod-as-cast directly under recommended()", async () => {
    expect(
      recommended({ typeAware: false }).rules?.["custom-rules/no-zod-as-cast"],
    ).toBe("error");
    const bad = await runRecommendedOxlint(
      "src/server/cast.ts",
      'import { z } from "zod";\nexport const A = z.custom<string>();\nexport const B = z.any();\n',
    );
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toContain("custom-rules(no-zod-as-cast)");
    const good = await runRecommendedOxlint(
      "src/server/checked.ts",
      'import { z } from "zod";\nexport const Fn = z.custom<() => void>((v) => typeof v === "function");\n',
    );
    expect(good.exitCode).toBe(0);
  });

  it("enables custom-rules/no-render-phase-updates directly under recommended()", async () => {
    expect(
      recommended({ typeAware: false }).rules?.[
        "custom-rules/no-render-phase-updates"
      ],
    ).toBe("error");
    const badSetState = await runRecommendedOxlint(
      "src/hooks/use-bad-render.ts",
      'import { useState } from "react";\nexport function useSynced(next: number): number {\n  const [value, setValue] = useState(0);\n  if (value !== next) { setValue(next); }\n  return value;\n}\n',
    );
    expect(badSetState.exitCode).not.toBe(0);
    expect(badSetState.output).toContain(
      "custom-rules(no-render-phase-updates)",
    );
    const badSchedule = await runRecommendedOxlint(
      "src/hooks/use-bad-schedule.ts",
      "export function useScheduled(n: number): number {\n  queueMicrotask(() => {});\n  return n;\n}\n",
    );
    expect(badSchedule.exitCode).not.toBe(0);
    expect(badSchedule.output).toContain(
      "custom-rules(no-render-phase-updates)",
    );
    const good = await runRecommendedOxlint(
      "src/hooks/use-good-render.ts",
      'import { useState } from "react";\nexport function useCounter(): [number, () => void] {\n  const [value, setValue] = useState(0);\n  return [value, () => { setValue((c) => c + 1); }];\n}\n',
    );
    expect(good.exitCode).toBe(0);
  });

  it("enables react/immutability, react/purity, and react/set-state-in-effect across .ts files", async () => {
    const base = recommended({ typeAware: false }).rules;
    const cases = [
      [
        "react/immutability",
        "react(immutability)",
        'import { useState } from "react";\nexport function useMut(n: number): number { const [s] = useState({ c: 0 }); s.c = n; return s.c; }\n',
      ],
      [
        "react/purity",
        "react(purity)",
        'import { useState } from "react";\nexport function useImpure(n: number): number { const [c] = useState(n); return c + Date.now(); }\n',
      ],
      [
        "react/set-state-in-effect",
        "react(set-state-in-effect)",
        'import { useEffect, useState } from "react";\nexport function useSync(n: number): number { const [c, set] = useState(0); useEffect(() => { set(n); }, [n]); return c; }\n',
      ],
    ] as const;
    for (const [rule, code, source] of cases) {
      expect(base?.[rule]).toBe("error");
      const res = await runRecommendedOxlint("src/hooks/use-bad.ts", source);
      expect(res.exitCode).not.toBe(0);
      expect(res.output).toContain(code);
    }
  });
});

describe("Ratcheted probation lint gates", () => {
  it("registers custom-rules/no-swallowed-catch for probation enforcement and rejects swallowed errors", async () => {
    expect(
      recommended({ typeAware: false }).rules?.[
        "custom-rules/no-swallowed-catch"
      ],
    ).toBeUndefined();
    const enable = { "custom-rules/no-swallowed-catch": "error" as const };
    const bad = await runRecommendedOxlint(
      "src/server/handler.ts",
      [
        "export async function run(work: () => Promise<void>): Promise<void> {",
        "  try { await work(); } catch { /* ignore */ }",
        "  await work().catch(() => undefined);",
        "}",
        "",
      ].join("\n"),
      enable,
    );
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toContain("custom-rules(no-swallowed-catch)");
    expect(bad.output).toContain("empty `catch` block");
    expect(bad.output).toContain("promise rejections in `.catch(...)`");

    const okHandled = await runRecommendedOxlint(
      "src/server/handler.ts",
      [
        "export async function run(",
        "  work: () => Promise<void>,",
        "  onError: (error: unknown) => void,",
        "): Promise<void> {",
        "  try { await work(); } catch (error) { onError(error); }",
        "}",
        "",
      ].join("\n"),
      enable,
    );
    const okTest = await runRecommendedOxlint(
      "src/server/handler.test.ts",
      "export function run(work: () => void): void { try { work(); } catch { /* ignore */ } }\n",
      enable,
    );
    expect([okHandled.exitCode, okTest.exitCode]).toEqual([0, 0]);
  });

  it("registers custom-rules/no-bare-void-call for probation enforcement and exempts .tsx", async () => {
    expect(
      recommended({ typeAware: false }).rules?.[
        "custom-rules/no-bare-void-call"
      ],
    ).toBeUndefined();
    const enable = { "custom-rules/no-bare-void-call": "error" as const };
    const bad = await runRecommendedOxlint(
      "src/server/worker.ts",
      "export function kick(run: () => Promise<void>): void {\n  void run();\n}\n",
      enable,
    );
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toContain("custom-rules(no-bare-void-call)");

    const okTsx = await runRecommendedOxlint(
      "src/client/button.tsx",
      "export function onClick(run: () => Promise<void>): void {\n  void run();\n}\n",
      enable,
    );
    const okTest = await runRecommendedOxlint(
      "src/server/worker.test.ts",
      "export function kick(run: () => Promise<void>): void {\n  void run();\n}\n",
      enable,
    );
    expect([okTsx.exitCode, okTest.exitCode]).toEqual([0, 0]);
  });

  it("registers custom-rules/max-effective-params for probation enforcement", async () => {
    const base = recommended({ typeAware: false }).rules;
    expect(base?.["custom-rules/max-effective-params"]).toBeUndefined();
    const paramsRule = {
      "custom-rules/max-effective-params": "error" as const,
    };
    const badParams = await runRecommendedOxlint(
      "src/server/params.ts",
      "export function f({ a, b, c, d, e, g }: Record<string, number>): number { return a + b + c + d + e + g; }\n",
      paramsRule,
    );
    expect(badParams.exitCode).not.toBe(0);
    expect(badParams.output).toContain("custom-rules(max-effective-params)");
    const okParams = await runRecommendedOxlint(
      "src/server/params-ok.ts",
      "export function f({ a, b, c, d, e }: Record<string, number>): number { return a + b + c + d + e; }\n",
      paramsRule,
    );
    expect(okParams.exitCode).toBe(0);
  });
});
