import { createRequire } from "node:module";
import type { TSESLint } from "@typescript-eslint/utils";
import astroPlugin from "eslint-plugin-astro";
import jsxA11y from "eslint-plugin-jsx-a11y";
import { jsxA11yRules } from "./configs/accessibility.js";

const localRequire = createRequire(import.meta.url);

export type AstroLintConfigOptions = {
  /** Additional ignore patterns beyond `.astro/**`, `dist/**`, `node_modules/**` */
  ignores?: string[];
  /** Include JSX accessibility rules on `.astro` templates (default: true) */
  accessibility?: boolean;
};

/**
 * Lightweight, untyped ESLint flat configuration strictly for `.astro` files.
 *
 * Oxlint handles all `.ts` and `.tsx` files; this config runs ESLint only on
 * `**\/*.astro` without `projectService` or any TypeScript program so template
 * compilation and `jsx-a11y` checks stay fast and crash-free.
 */
export function astroLintConfig(
  options: AstroLintConfigOptions = {},
): TSESLint.FlatConfig.ConfigArray {
  const { ignores = [], accessibility = true } = options;

  const flatBase = (astroPlugin.configs?.["flat/base"] ??
    []) as TSESLint.FlatConfig.ConfigArray;

  const tsParserPath = localRequire.resolve("@typescript-eslint/parser");

  const configs: TSESLint.FlatConfig.ConfigArray = [
    {
      ignores: [
        "**/.astro/**",
        "**/dist/**",
        "**/build/**",
        "**/node_modules/**",
        "**/*.ts",
        "**/*.tsx",
        "**/*.js",
        "**/*.jsx",
        "**/*.mjs",
        "**/*.cjs",
        ...ignores,
      ],
    },
    ...flatBase,
    {
      files: ["**/*.astro"],
      plugins: {
        astro: astroPlugin,
      },
      languageOptions: {
        parserOptions: {
          parser: tsParserPath,
          extraFileExtensions: [".astro"],
        },
      },
      rules: {
        "astro/no-conflict-set-directives": "error",
        "astro/no-deprecated-astro-canonicalurl": "error",
        "astro/no-deprecated-astro-fetchcontent": "error",
        "astro/no-deprecated-astro-resolve": "error",
        "astro/no-deprecated-getentrybyslug": "error",
        "astro/no-unused-define-vars-in-style": "error",
        "astro/valid-compile": "error",
      },
    },
  ];

  if (accessibility) {
    configs.push({
      files: ["**/*.astro"],
      plugins: {
        "jsx-a11y": jsxA11y,
      },
      rules: {
        ...(jsxA11yRules as TSESLint.Linter.RulesRecord),
        "jsx-a11y/interactive-supports-focus": "error",
        "jsx-a11y/no-interactive-element-to-noninteractive-role": "error",
        "jsx-a11y/no-noninteractive-element-interactions": "error",
        "jsx-a11y/no-static-element-interactions": "error",
      },
    });
  }

  return configs;
}
