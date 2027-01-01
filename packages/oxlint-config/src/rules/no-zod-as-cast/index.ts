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
const ROOTS = new Set(["z", "zod", "Zod"]);
const HELPERS = new Set(["infer", "output", "input"]);
const ZOD_METHODS = new Set(["safeParse", "parseAsync", "safeParseAsync"]);
const NON_ZOD = new Set(
  "JSON Date URL path qs yaml YAML toml TOML semver cron querystring ini INI xml XML csv CSV cookie Cookie dotenv ms bytes Temporal".split(
    " ",
  ),
);

const prop = (n: TSESTree.MemberExpression): string | null =>
  !n.computed && n.property.type === T.Identifier
    ? n.property.name
    : n.computed &&
        n.property.type === T.Literal &&
        typeof n.property.value === "string"
      ? n.property.value
      : null;

const isTrue = (n: TSESTree.Expression | null): boolean =>
  n !== null && n.type === T.Literal && n.value === true;

function isVacuous(arg: TSESTree.CallExpressionArgument): boolean {
  if (arg.type === T.Identifier && arg.name === "undefined") return true;
  if (arg.type === T.Literal && arg.value === null) return true;
  if (
    arg.type !== T.ArrowFunctionExpression &&
    arg.type !== T.FunctionExpression
  )
    return false;
  if (arg.body.type !== T.BlockStatement) return isTrue(arg.body);
  const [stmt] = arg.body.body;
  return (
    arg.body.body.length === 1 &&
    stmt?.type === T.ReturnStatement &&
    isTrue(stmt.argument)
  );
}

function unwrapSubject(node: TSESTree.Expression): TSESTree.Expression {
  let cur = node;
  for (;;) {
    if (cur.type === T.AwaitExpression) cur = cur.argument;
    else if (
      cur.type === T.ChainExpression ||
      cur.type === T.TSNonNullExpression ||
      cur.type === T.TSAsExpression ||
      cur.type === T.TSSatisfiesExpression ||
      cur.type === T.TSTypeAssertion
    )
      cur = cur.expression;
    else if (cur.type === T.MemberExpression && prop(cur) === "data")
      cur = cur.object;
    else return cur;
  }
}

function isNonZodParser(r: TSESTree.Expression): boolean {
  if (r.type === T.Identifier) return NON_ZOD.has(r.name);
  return (
    r.type === T.MemberExpression &&
    r.object.type === T.Identifier &&
    r.object.name === "globalThis" &&
    NON_ZOD.has(prop(r) ?? "")
  );
}

function zodParseMethod(node: TSESTree.Expression): string | null {
  const cur = unwrapSubject(node);
  if (cur.type !== T.CallExpression || cur.callee.type !== T.MemberExpression)
    return null;
  const m = prop(cur.callee);
  if (m === null) return null;
  if (ZOD_METHODS.has(m)) return m;
  return m === "parse" && !isNonZodParser(cur.callee.object) ? "parse" : null;
}

type Msg =
  | "uncheckedZodCustom"
  | "zodAny"
  | "zodParseAsCast"
  | "asZodInferCast";

export const noZodAsCast = createRule<[], Msg>({
  name: "no-zod-as-cast",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Zod-as-cast patterns and unsafe Zod boundary casts.",
    },
    messages: {
      uncheckedZodCustom:
        "Do not use `z.custom<T>()` without a real runtime validator predicate; it acts as an unsafe type cast. Provide a runtime check or build a concrete Zod schema.",
      zodAny:
        "Do not use `z.any()`; it disables runtime validation and leaks `any`. Use a concrete Zod schema or `z.unknown()`.",
      zodParseAsCast:
        "Do not use a type assertion on a Zod `{{method}}()` result. Tighten the Zod schema or use `.transform()` / `.pipe()` instead.",
      asZodInferCast:
        "Do not cast to `z.{{helper}}<...>` with a type assertion. Validate the value with the schema's `.parse()` or `.safeParse()` instead.",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    if (SKIP.test(context.filename.replaceAll("\\", "/"))) return {};
    function checkAssert(
      node: TSESTree.TSAsExpression | TSESTree.TSTypeAssertion,
    ): void {
      const t = node.typeAnnotation;
      if (
        t.type === T.TSUnknownKeyword ||
        (t.type === T.TSTypeReference &&
          t.typeName.type === T.Identifier &&
          t.typeName.name === "const")
      )
        return;
      if (
        t.type === T.TSTypeReference &&
        t.typeName.type === T.TSQualifiedName &&
        t.typeName.left.type === T.Identifier &&
        ROOTS.has(t.typeName.left.name) &&
        HELPERS.has(t.typeName.right.name)
      ) {
        context.report({
          node,
          messageId: "asZodInferCast",
          data: { helper: t.typeName.right.name },
        });
        return;
      }
      const method = zodParseMethod(node.expression);
      if (method !== null)
        context.report({ node, messageId: "zodParseAsCast", data: { method } });
    }
    return {
      CallExpression(node: TSESTree.CallExpression) {
        if (
          node.callee.type !== T.MemberExpression ||
          node.callee.object.type !== T.Identifier ||
          !ROOTS.has(node.callee.object.name)
        )
          return;
        const m = prop(node.callee);
        if (m === "any") context.report({ node, messageId: "zodAny" });
        else if (
          m === "custom" &&
          (node.arguments[0] === undefined || isVacuous(node.arguments[0]))
        )
          context.report({ node, messageId: "uncheckedZodCustom" });
      },
      TSAsExpression: checkAssert,
      TSTypeAssertion: checkAssert,
    };
  },
});
