import type { TSESLint, TSESTree } from "@typescript-eslint/utils";
import { ESLintUtils } from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

type RestrictedSyntaxEntry =
  | string
  | {
      selector: string;
      message?: string;
    };

export const noRestrictedSyntax = createRule<
  RestrictedSyntaxEntry[],
  "restrictedSyntax"
>({
  name: "no-restricted-syntax",
  meta: {
    type: "suggestion",
    docs: {
      description: "Disallow specified AST syntax patterns via selectors",
    },
    messages: {
      restrictedSyntax: "{{message}}",
    },
    schema: {
      type: "array",
      items: {
        oneOf: [
          { type: "string" },
          {
            type: "object",
            properties: {
              selector: { type: "string" },
              message: { type: "string" },
            },
            required: ["selector"],
            additionalProperties: false,
          },
        ],
      },
      uniqueItems: true,
    },
  },
  create(context) {
    const listeners: TSESLint.RuleListener = {};

    for (const option of context.options) {
      const selector = typeof option === "string" ? option : option.selector;
      const customMessage =
        typeof option === "string"
          ? `Using '${selector}' is not allowed.`
          : (option.message ?? `Using '${selector}' is not allowed.`);

      listeners[selector] = (node: TSESTree.Node) => {
        context.report({
          node,
          messageId: "restrictedSyntax",
          data: { message: customMessage },
        });
      };
    }

    return listeners;
  },
});
