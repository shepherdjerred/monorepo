/**
 * @shepherdjerred/oxlint-config
 *
 * Shared Oxlint configuration for TypeScript, React, accessibility, and custom
 * repository rules across the monorepo.
 */
import { createRequire } from "node:module";
import {
  defineConfig,
  type DummyRuleMap,
  type ExternalPluginEntry,
  type OxlintConfig,
  type OxlintEnv,
  type OxlintGlobals,
  type OxlintOverride,
} from "oxlint";
import {
  coreRules,
  jsPluginBaseRules,
  restrictedNodeImportPaths,
} from "./configs/base-rules.js";
import { importRules } from "./configs/import-rules.js";
import {
  oxcRules,
  promiseRules,
  vitestOverride,
} from "./configs/strict-rules.js";
import { unicornExtraRules, unicornRules } from "./configs/unicorn-rules.js";
import {
  typescriptFileDisabledCoreRules,
  typescriptRules,
} from "./configs/typescript-rules.js";
import { reactOverride } from "./configs/react.js";
import { accessibilityOverride } from "./configs/accessibility.js";

const localRequire = createRequire(import.meta.url);

function resolvePlugin(specifier: string): string {
  return localRequire.resolve(specifier);
}

export const defaultIgnorePatterns: readonly string[] = [
  "**/generated/**/*",
  "**/dist/**/*",
  "**/build/**/*",
  "**/.cache/**/*",
  "**/node_modules/**/*",
  "**/.astro/**/*",
  "**/*.astro",
  "**/*.md",
  "**/*.mdx",
  "**/*.mjs",
  "**/*.js",
  "**/*.cjs",
];

export type CustomRulesOptions = {
  /** Enable Raw* naming rule (no `*Dto` suffix) */
  noDtoNaming?: boolean;
  /** Enable structured logging rule */
  structuredLogging?: boolean;
  /** Enable shadcn token restriction rule */
  noShadcnThemeTokens?: boolean;
};

export type RecommendedOptions = {
  /** Include React and React Hooks rules */
  react?: boolean;
  /** Include accessibility (jsx-a11y) rules */
  accessibility?: boolean;
  /** Replace default ignore patterns (prefer `extraIgnores` to keep standard ignores) */
  ignores?: string[];
  /** Additional ignore patterns appended to the default ignore patterns */
  extraIgnores?: string[];
  /** Custom rule toggles */
  customRules?: CustomRulesOptions;
  /** Additional top-level rules merged on top of the preset */
  rules?: DummyRuleMap;
  /** Additional overrides appended after preset overrides */
  overrides?: OxlintOverride[];
  /** Additional JS plugins appended to the preset's JS plugins */
  jsPlugins?: ExternalPluginEntry[];
  /** Additional environment globals */
  env?: OxlintEnv;
  /** Additional explicit globals */
  globals?: OxlintGlobals;
  /** Enable type-aware linting via tsgolint (default: true) */
  typeAware?: boolean;
};

export function baseJsPlugins(): ExternalPluginEntry[] {
  return [
    { name: "regexp", specifier: resolvePlugin("eslint-plugin-regexp") },
    {
      name: "eslint-comments",
      specifier: resolvePlugin(
        "@eslint-community/eslint-plugin-eslint-comments",
      ),
    },
    {
      name: "no-secrets",
      specifier: resolvePlugin("eslint-plugin-no-secrets"),
    },
    {
      name: "sonarjs",
      specifier: resolvePlugin("./plugins/sonarjs-cognitive.js"),
    },
    {
      name: "unicorn-extra",
      specifier: resolvePlugin("./plugins/unicorn-extra.js"),
    },
    {
      name: "custom-rules",
      specifier: resolvePlugin("./rules/plugin.js"),
    },
  ];
}

/**
 * `custom-rules/no-use-effect` and `custom-rules/no-render-phase-updates` are
 * deliberately absent: their findings are counted per file by the root lint
 * ratchet (`bun run lint-ratchet`), not banned or warned about here.
 */
function buildCustomRuleSettings(
  customRules: CustomRulesOptions,
): DummyRuleMap {
  const settings: DummyRuleMap = {
    // Always on — type safety
    "custom-rules/no-type-assertions": "error",
    "custom-rules/no-type-guards": "error",
    "custom-rules/no-function-overloads": "error",
    // Always on — code organization & naming
    // Probation aliases and `export *` in entry points are counted by `bun run lint-ratchet`.
    "custom-rules/no-re-exports": [
      "error",
      { aliases: false, allowExportAll: true },
    ],
    "custom-rules/no-parent-imports": "error",
    "custom-rules/no-relative-packages": "error",
    "custom-rules/naming-convention": "error",
    // Always on — async style
    "custom-rules/prefer-async-await": "error",
    // Bun-specific
    "custom-rules/prefer-bun-apis": "error",
    "custom-rules/require-ts-extensions": "error",
    "custom-rules/require-windows-hide": "error",
    // Always on — zero-baseline security & determinism gates
    "custom-rules/no-unsafe-security-patterns": "error",
    "custom-rules/no-nondeterministic-domain": "error",
    // Always on — Zod (`no-redundant-zod-parse` and TypeChecker `zod-schema-naming` run via `oxlint-run`)
    "custom-rules/prefer-zod-validation": "error",
  };

  if (customRules.noDtoNaming === true) {
    settings["custom-rules/no-dto-naming"] = "error";
  }
  if (customRules.structuredLogging === true) {
    settings["custom-rules/prefer-structured-logging"] = "error";
  }
  if (customRules.noShadcnThemeTokens === true) {
    settings["custom-rules/no-shadcn-theme-tokens"] = "error";
  }

  return settings;
}

/**
 * Pre-composed Oxlint configuration matching the monorepo's quality policy.
 */
export function recommended(options: RecommendedOptions = {}): OxlintConfig {
  const {
    react = false,
    accessibility = false,
    ignores,
    extraIgnores = [],
    customRules = {
      noDtoNaming: false,
      structuredLogging: false,
      noShadcnThemeTokens: false,
    },
    rules: extraRules = {},
    overrides: extraOverrides = [],
    jsPlugins: extraJsPlugins = [],
    env = {},
    globals,
    typeAware = true,
  } = options;

  const ignorePatterns =
    ignores === undefined
      ? [...defaultIgnorePatterns, ...extraIgnores]
      : [...ignores, ...extraIgnores];

  const customRuleSettings = buildCustomRuleSettings(customRules);

  const overrides: OxlintOverride[] = [
    {
      files: ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts"],
      rules: typescriptFileDisabledCoreRules,
    },
    {
      // Ambient declaration files legitimately require `interface` for
      // declaration merging (e.g., ImportMetaEnv, TanStack Router Register).
      files: ["**/*.d.ts"],
      rules: {
        "typescript/consistent-type-definitions": "off",
      },
    },
  ];

  if (react) {
    overrides.push(reactOverride());
  }

  if (accessibility) {
    overrides.push(accessibilityOverride());
  }

  overrides.push(
    vitestOverride(),
    {
      files: ["**/*.test.ts", "**/*.test.tsx", "**/*.integration.test.ts"],
      rules: {
        "max-lines": [
          "error",
          { max: 1500, skipBlankLines: false, skipComments: false },
        ],
        "max-lines-per-function": [
          "error",
          { max: 200, skipBlankLines: true, skipComments: true },
        ],
        "typescript/no-explicit-any": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-argument": "off",
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-return": "off",
        "typescript/no-unsafe-type-assertion": "off",
        "typescript/require-await": "off",
        "typescript/await-thenable": "off",
        "typescript/no-confusing-void-expression": "off",
        "typescript/strict-void-return": "off",
        "typescript/no-non-null-assertion": "off",
        "typescript/no-unnecessary-condition": "off",
        "typescript/strict-boolean-expressions": "off",
        "custom-rules/no-type-assertions": "error",
        "custom-rules/prefer-zod-validation": "off",
      },
    },
    {
      files: ["**/*.integration.test.ts"],
      rules: {
        "custom-rules/prisma-client-disconnect": "error",
      },
    },
    {
      files: [
        "oxlint.config.ts",
        "**/oxlint.config.ts",
        "eslint.config.ts",
        "**/eslint.config.ts",
      ],
      rules: {
        "custom-rules/no-parent-imports": "off",
        "custom-rules/no-relative-packages": "off",
        "custom-rules/prefer-bun-apis": "off",
        "no-restricted-imports": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-return": "off",
      },
    },
    ...extraOverrides,
  );

  const config: OxlintConfig = {
    plugins: ["typescript", "unicorn", "import", "oxc", "promise"],
    jsPlugins: [...baseJsPlugins(), ...extraJsPlugins],
    categories: {
      correctness: "off",
    },
    options: {
      typeAware,
      reportUnusedDisableDirectives: "error",
      respectEslintDisableDirectives: true,
    },
    env: {
      builtin: true,
      browser: true,
      es2026: true,
      ...env,
    },
    ignorePatterns,
    rules: {
      ...coreRules,
      ...oxcRules,
      ...promiseRules,
      ...importRules,
      ...unicornRules,
      ...unicornExtraRules,
      ...jsPluginBaseRules,
      ...typescriptRules,
      ...customRuleSettings,
      ...extraRules,
    },
    overrides,
  };

  if (globals !== undefined) {
    config.globals = globals;
  }

  return defineConfig(config);
}

export { defineConfig, restrictedNodeImportPaths };
export type {
  DummyRuleMap,
  ExternalPluginEntry,
  OxlintConfig,
  OxlintEnv,
  OxlintGlobals,
  OxlintOverride,
};
export default recommended;
