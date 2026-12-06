import { customRulesPlugin as eslintCustomRules } from "@shepherdjerred/eslint-config/rules";
import { zodSchemaNaming } from "./zod-schema-naming.js";
import { namingConvention } from "./naming-convention.js";
import { noRelativePackages } from "./no-relative-packages.js";
import { noRestrictedSyntax } from "./no-restricted-syntax.js";

const {
  "no-redundant-zod-parse": _typeAwareZodRule,
  "zod-schema-naming": _typeAwareNamingRule,
  ...sharedAstRules
} = eslintCustomRules.rules;

/**
 * Custom Oxlint JS plugin containing all pure-AST custom rules.
 *
 * Note: `no-redundant-zod-parse` requires TypeScript type-checker semantics and
 * is enforced in parallel by `oxlint-run` via `checkZodTypes()`.
 */
export const customRulesPlugin = {
  meta: {
    name: "custom-rules",
  },
  rules: {
    ...sharedAstRules,
    "zod-schema-naming": zodSchemaNaming,
    "naming-convention": namingConvention,
    "no-relative-packages": noRelativePackages,
    "no-restricted-syntax": noRestrictedSyntax,
  },
};

export {
  zodSchemaNaming,
  namingConvention,
  noRelativePackages,
  noRestrictedSyntax,
};
