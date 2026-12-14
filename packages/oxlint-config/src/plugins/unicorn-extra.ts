import { createRequire } from "node:module";
import unicornPlugin from "eslint-plugin-unicorn";

const localRequire = createRequire(import.meta.url);
const unicornRequire = createRequire(
  localRequire.resolve("eslint-plugin-unicorn"),
);

function toPlainRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(Object.entries(value));
}

function loadBrowserGlobals(): Record<string, unknown> {
  const pkg: unknown = unicornRequire("globals");
  if (typeof pkg !== "object" || pkg === null || !("browser" in pkg)) {
    throw new Error("globals package is missing expected browser globals");
  }
  return toPlainRecord(pkg.browser);
}

const browserGlobals = loadBrowserGlobals();
const allRules: Record<string, unknown> = Object.fromEntries(
  Object.entries(unicornPlugin.rules ?? {}),
);

function pickRule(name: string): unknown {
  const rule = allRules[name];
  if (rule === undefined) {
    throw new Error(`eslint-plugin-unicorn is missing expected rule "${name}"`);
  }
  return rule;
}

/**
 * Wrap `unicorn/isolated-functions` so browser globals (such as `document`,
 * `window`, `getComputedStyle`, `Node`) are recognized inside isolated browser
 * callbacks like Playwright `page.evaluate(...)`, matching ESLint's
 * `globals.browser` configuration.
 */
function wrapIsolatedFunctions(rawRule: unknown): unknown {
  if (
    typeof rawRule !== "object" ||
    rawRule === null ||
    !("create" in rawRule) ||
    typeof rawRule.create !== "function"
  ) {
    throw new Error("eslint-plugin-unicorn isolated-functions rule is invalid");
  }
  const createFn = rawRule.create;
  const meta = "meta" in rawRule ? rawRule.meta : undefined;
  return {
    meta,
    create(context: {
      options?: Record<string, unknown>[];
      languageOptions?: { globals?: Record<string, unknown> };
    }): unknown {
      const existingOpts = context.options?.[0] ?? {};
      const existingOverride = toPlainRecord(existingOpts["overrideGlobals"]);
      const mergedOptions = [
        {
          ...existingOpts,
          overrideGlobals: {
            ...browserGlobals,
            ...existingOverride,
          },
        },
        ...(context.options?.slice(1) ?? []),
      ];
      const wrappedContext: unknown = Object.create(context);
      if (typeof wrappedContext === "object" && wrappedContext !== null) {
        Object.defineProperty(wrappedContext, "options", {
          value: mergedOptions,
          enumerable: true,
          configurable: true,
        });
      }
      return Reflect.apply(createFn, rawRule, [wrappedContext]);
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
