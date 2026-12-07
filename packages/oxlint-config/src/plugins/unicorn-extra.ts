import { createRequire } from "node:module";
import unicornPlugin from "eslint-plugin-unicorn";

const localRequire = createRequire(import.meta.url);
const unicornRequire = createRequire(
  localRequire.resolve("eslint-plugin-unicorn"),
);
const globalsPkg = unicornRequire("globals") as {
  browser: Record<string, boolean | "readonly" | "writable">;
};

const allRules = unicornPlugin.rules as Record<string, unknown>;

function pickRule(name: string): unknown {
  const rule = allRules[name];
  if (rule === undefined) {
    throw new Error(`eslint-plugin-unicorn is missing expected rule "${name}"`);
  }
  return rule;
}

type EslintRuleObject = {
  meta?: unknown;
  create: (context: {
    options?: Record<string, unknown>[];
    languageOptions?: { globals?: Record<string, unknown> };
  }) => unknown;
};

/**
 * Wrap `unicorn/isolated-functions` so browser globals (such as `document`,
 * `window`, `getComputedStyle`, `Node`) are recognized inside isolated browser
 * callbacks like Playwright `page.evaluate(...)`, matching ESLint's
 * `globals.browser` configuration.
 */
function wrapIsolatedFunctions(rawRule: unknown): unknown {
  const rule = rawRule as EslintRuleObject;
  return {
    meta: rule.meta,
    create(context: {
      options?: Record<string, unknown>[];
      languageOptions?: { globals?: Record<string, unknown> };
    }): unknown {
      const existingOpts = context.options?.[0] ?? {};
      const existingOverride =
        (existingOpts["overrideGlobals"] as
          | Record<string, unknown>
          | undefined) ?? {};
      const mergedOptions = [
        {
          ...existingOpts,
          overrideGlobals: {
            ...globalsPkg.browser,
            ...existingOverride,
          },
        },
        ...(context.options?.slice(1) ?? []),
      ];
      const wrappedContext = Object.create(context) as typeof context;
      Object.defineProperty(wrappedContext, "options", {
        value: mergedOptions,
        enumerable: true,
        configurable: true,
      });
      return rule.create(wrappedContext);
    },
  };
}

/**
 * Lightweight shim exposing only the 6 reviewed Unicorn rules not yet
 * implemented natively in Oxlint's Rust `unicorn` plugin, preserving 100%
 * parity with the retired `@shepherdjerred/eslint-config` reviewed Unicorn policy.
 */
const unicornExtraPlugin = {
  meta: {
    name: "unicorn-extra",
  },
  rules: {
    "expiring-todo-comments": pickRule("expiring-todo-comments"),
    "isolated-functions": wrapIsolatedFunctions(pickRule("isolated-functions")),
    "no-unnecessary-polyfills": pickRule("no-unnecessary-polyfills"),
    "prefer-simple-condition-first": pickRule("prefer-simple-condition-first"),
    "prefer-switch": pickRule("prefer-switch"),
    "prefer-unicode-code-point-escapes": pickRule(
      "prefer-unicode-code-point-escapes",
    ),
  },
};

export default unicornExtraPlugin;
