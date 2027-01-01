import { satoriBestPractices } from "./satori-best-practices.js";
import { prismaClientDisconnect } from "./prisma-client-disconnect.js";
import { noTypeAssertions } from "./no-type-assertions.js";
import { preferZodValidation } from "./prefer-zod-validation.js";
import { preferBunApis } from "./prefer-bun-apis.js";
import { noReExports } from "./no-re-exports.js";
import { noUseEffect } from "./no-use-effect.js";
import { noRenderPhaseUpdates } from "./no-render-phase-updates.js";
import { noFunctionOverloads } from "./no-function-overloads.js";
import { noParentImports } from "./no-parent-imports.js";
import { noTypeGuards } from "./no-type-guards.js";
import { requireTsExtensions } from "./require-ts-extensions.js";
import { preferAsyncAwait } from "./prefer-async-await.js";
import { noDtoNaming } from "./no-dto-naming.js";
import { preferStructuredLogging } from "./prefer-structured-logging.js";
import { noShadcnThemeTokens } from "./no-shadcn-theme-tokens.js";
import { requireContainerResources } from "./require-container-resources.js";
import { namingConvention } from "./naming-convention.js";
import { noRelativePackages } from "./no-relative-packages.js";
import { noRestrictedSyntax } from "./no-restricted-syntax.js";
import {
  noNondeterministicDomain,
  noUnsafeSecurityPatterns,
} from "./no-unsafe-security-patterns.js";
import { requireWindowsHide } from "./require-windows-hide.js";
import { requireFetchSignal } from "./require-fetch-signal/rule.js";
import { noHardcodedInfraHosts } from "./no-hardcoded-infra-hosts/rule.js";
import { noDirectEnvAccess } from "./no-direct-env-access/index.js";
import { requireZodAtJsonBoundary } from "./require-zod-at-json-boundary/rule.js";
import { noSwallowedCatch } from "./no-swallowed-catch/index.js";
import { noBareVoidCall } from "./no-bare-void-call/index.js";
import { noZodAsCast } from "./no-zod-as-cast/index.js";
import { maxEffectiveParams } from "./max-effective-params/index.js";

/**
 * Custom Oxlint JS plugin containing all pure-AST custom rules.
 *
 * Note: `no-redundant-zod-parse` and `zod-schema-naming` require TypeScript
 * type-checker semantics and are enforced in parallel by `oxlint-run` via
 * `checkZodTypes()`.
 */
export const customRulesPlugin = {
  meta: {
    name: "custom-rules",
  },
  rules: {
    "satori-best-practices": satoriBestPractices,
    "prisma-client-disconnect": prismaClientDisconnect,
    "no-type-assertions": noTypeAssertions,
    "prefer-zod-validation": preferZodValidation,
    "prefer-bun-apis": preferBunApis,
    "no-re-exports": noReExports,
    "no-use-effect": noUseEffect,
    "no-render-phase-updates": noRenderPhaseUpdates,
    "no-function-overloads": noFunctionOverloads,
    "no-parent-imports": noParentImports,
    "no-type-guards": noTypeGuards,
    "require-ts-extensions": requireTsExtensions,
    "prefer-async-await": preferAsyncAwait,
    "no-dto-naming": noDtoNaming,
    "prefer-structured-logging": preferStructuredLogging,
    "no-shadcn-theme-tokens": noShadcnThemeTokens,
    "require-container-resources": requireContainerResources,
    "naming-convention": namingConvention,
    "no-relative-packages": noRelativePackages,
    "no-restricted-syntax": noRestrictedSyntax,
    "no-unsafe-security-patterns": noUnsafeSecurityPatterns,
    "no-nondeterministic-domain": noNondeterministicDomain,
    "require-windows-hide": requireWindowsHide,
    "require-fetch-signal": requireFetchSignal,
    "no-hardcoded-infra-hosts": noHardcodedInfraHosts,
    "no-direct-env-access": noDirectEnvAccess,
    "require-zod-at-json-boundary": requireZodAtJsonBoundary,
    "no-swallowed-catch": noSwallowedCatch,
    "no-bare-void-call": noBareVoidCall,
    "no-zod-as-cast": noZodAsCast,
    "max-effective-params": maxEffectiveParams,
  },
};
