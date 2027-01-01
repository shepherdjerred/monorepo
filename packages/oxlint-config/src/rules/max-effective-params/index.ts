import {
  AST_NODE_TYPES as T,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}/index.ts`,
);
const SKIP =
  /\.(?:test|spec|test-fixtures)\.[cm]?[jt]sx?$|(?:^|\/)(?:test|tests|testing|__tests__|fixtures|__fixtures__|test-fixtures|e2e)\//u;
type Fn =
  | TSESTree.FunctionDeclaration
  | TSESTree.FunctionExpression
  | TSESTree.ArrowFunctionExpression;

function countParams(params: readonly TSESTree.Parameter[]): number {
  let count = 0;
  for (const [i, p] of params.entries()) {
    if (i === 0 && p.type === T.Identifier && p.name === "this") continue;
    let cur = p;
    for (;;) {
      if (cur.type === T.AssignmentPattern) cur = cur.left;
      else if (cur.type === T.TSParameterProperty) cur = cur.parameter;
      else break;
    }
    count +=
      cur.type === T.ObjectPattern ? Math.max(1, cur.properties.length) : 1;
  }
  return count;
}

function fnLabel(node: Fn): string {
  if (node.type !== T.ArrowFunctionExpression && node.id !== null)
    return ` \`${node.id.name}\``;
  const p = node.parent;
  if (p.type === T.VariableDeclarator && p.id.type === T.Identifier)
    return ` \`${p.id.name}\``;
  if (
    (p.type === T.MethodDefinition || p.type === T.Property) &&
    !p.computed &&
    p.key.type === T.Identifier
  )
    return ` \`${p.key.name}\``;
  return "";
}

export const maxEffectiveParams = createRule<
  [{ max?: number }?],
  "tooManyEffectiveParams"
>({
  name: "max-effective-params",
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Enforce a maximum effective parameter count including destructured object keys.",
    },
    messages: {
      tooManyEffectiveParams:
        "Function{{name}} has too many effective parameters ({{count}}). Maximum allowed is {{max}}. Group related inputs into a cohesive domain object or split the function.",
    },
    schema: [
      {
        type: "object",
        properties: { max: { type: "integer", minimum: 1 } },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ max: 5 }],
  },
  create(context, [options]) {
    if (SKIP.test(context.filename.replaceAll("\\", "/"))) return {};
    const max = options?.max ?? 5;
    const check = (node: Fn): void => {
      const count = countParams(node.params);
      if (count > max)
        context.report({
          node,
          messageId: "tooManyEffectiveParams",
          data: {
            name: fnLabel(node),
            count: String(count),
            max: String(max),
          },
        });
    };
    return {
      FunctionDeclaration: check,
      FunctionExpression: check,
      ArrowFunctionExpression: check,
    };
  },
});
