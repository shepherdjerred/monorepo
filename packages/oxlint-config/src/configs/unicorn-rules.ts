import type { DummyRuleMap } from "oxlint";

const errorRules = (list: string, prefix: string): DummyRuleMap =>
  Object.fromEntries(
    list
      .trim()
      .split(/\s+/u)
      .map((name) => [`${prefix}${name}`, "error"]),
  );

/**
 * Reviewed Unicorn rule policy matching the repository's accepted set.
 *
 * Explicitly omitted:
 * - Formatting-conflicting rules (`empty-brace-spaces`, `no-nested-ternary`,
 *   `number-literal-case`, `template-indent`)
 * - Disabled repo overrides (`name-replacements`, `no-null`, `no-process-exit`,
 *   `prefer-single-call`, `switch-case-braces`, `no-immediate-mutation`,
 *   `no-array-reduce`, `no-for-each`, `no-array-reverse`, `no-array-sort`,
 *   `prefer-top-level-await`)
 */
export const unicornRules: DummyRuleMap = {
  ...errorRules(
    `
    catch-error-name consistent-assert consistent-date-clone
    consistent-empty-array-spread consistent-existence-index-check
    consistent-function-scoping consistent-template-literal-escape error-message
    escape-case explicit-length-check import-style new-for-builtins
    no-abusive-eslint-disable no-accessor-recursion no-anonymous-default-export
    no-array-callback-reference no-array-method-this-argument
    no-await-expression-member no-await-in-promise-methods no-console-spaces
    no-document-cookie no-empty-file no-instanceof-builtins
    no-invalid-fetch-options no-invalid-remove-event-listener no-lonely-if
    no-magic-array-flat-depth no-negated-condition no-negation-in-equality-check
    no-new-array no-new-buffer no-object-as-default-parameter
    no-single-promise-in-promise-methods no-static-only-class no-thenable
    no-this-assignment no-typeof-undefined no-unnecessary-array-flat-depth
    no-unnecessary-array-splice-count no-unnecessary-await
    no-unnecessary-slice-end no-unreadable-array-destructuring
    no-unreadable-iife no-useless-collection-argument
    no-useless-error-capture-stack-trace no-useless-fallback-in-spread
    no-useless-iterator-to-array no-useless-length-check
    no-useless-promise-resolve-reject no-useless-spread no-useless-switch-case
    no-zero-fractions numeric-separators-style prefer-add-event-listener
    prefer-array-find prefer-array-flat prefer-array-flat-map
    prefer-array-index-of prefer-array-some prefer-at prefer-bigint-literals
    prefer-blob-reading-methods prefer-class-fields prefer-classlist-toggle
    prefer-code-point prefer-date-now prefer-default-parameters
    prefer-dom-node-append prefer-dom-node-dataset prefer-dom-node-remove
    prefer-dom-node-text-content prefer-event-target prefer-export-from
    prefer-global-this prefer-includes prefer-keyboard-event-key
    prefer-logical-operator-over-ternary prefer-math-min-max prefer-math-trunc
    prefer-modern-dom-apis prefer-modern-math-apis prefer-module
    prefer-native-coercion-functions prefer-negative-index prefer-node-protocol
    prefer-number-properties prefer-object-from-entries
    prefer-optional-catch-binding prefer-prototype-methods prefer-query-selector
    prefer-reflect-apply prefer-regexp-test prefer-response-static-json
    prefer-set-has prefer-set-size prefer-spread prefer-string-raw
    prefer-string-replace-all prefer-string-slice prefer-string-starts-ends-with
    prefer-string-trim-start-end prefer-structured-clone prefer-ternary
    prefer-type-error relative-url-style require-array-join-separator
    require-module-attributes require-module-specifiers
    require-number-to-fixed-digits-argument switch-case-break-position
    text-encoding-identifier-case throw-new-error
  `,
    "unicorn/",
  ),
  "unicorn/filename-case": ["error", { case: "kebabCase" }],
  "unicorn/no-useless-undefined": ["error", { checkArguments: false }],
};

/**
 * The 6 reviewed Unicorn rules loaded via `src/plugins/unicorn-extra.ts` until
 * Oxlint implements them natively in Rust.
 */
export const unicornExtraRules: DummyRuleMap = errorRules(
  `
  expiring-todo-comments isolated-functions no-unnecessary-polyfills
  prefer-simple-condition-first prefer-switch
  prefer-unicode-code-point-escapes
`,
  "unicorn-extra/",
);
