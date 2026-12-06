import type { TSESTree } from "@typescript-eslint/utils";
import { AST_NODE_TYPES, ESLintUtils } from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

function isPascalCase(name: string): boolean {
  return /^_?[A-Z][a-zA-Z0-9]*$/.test(name);
}

function isCamelCase(name: string): boolean {
  return /^_?[a-z][a-zA-Z0-9]*$/.test(name);
}

function unwrapExpression(expr: TSESTree.Expression): TSESTree.Expression {
  let current = expr;
  while (
    current.type === AST_NODE_TYPES.TSAsExpression ||
    current.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    current.type === AST_NODE_TYPES.TSNonNullExpression ||
    current.type === AST_NODE_TYPES.TSTypeAssertion
  ) {
    current = current.expression;
  }
  return current;
}

function isZodTypeNode(typeNode: TSESTree.TypeNode): boolean {
  if (typeNode.type === AST_NODE_TYPES.TSTypeReference) {
    if (typeNode.typeName.type === AST_NODE_TYPES.Identifier) {
      return typeNode.typeName.name.includes("Zod");
    }
    if (typeNode.typeName.type === AST_NODE_TYPES.TSQualifiedName) {
      const right = typeNode.typeName.right.name;
      const left =
        typeNode.typeName.left.type === AST_NODE_TYPES.Identifier
          ? typeNode.typeName.left.name
          : "";
      return right.includes("Zod") || left === "z" || left === "zod";
    }
  }
  return false;
}

function isZodExpression(
  node: TSESTree.Expression,
  schemaHelperImports: ReadonlySet<string>,
): boolean {
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression
  ) {
    if (isZodTypeNode(node.typeAnnotation)) {
      return true;
    }
    return isZodExpression(node.expression, schemaHelperImports);
  }

  const expr = unwrapExpression(node);

  if (expr.type === AST_NODE_TYPES.Identifier) {
    return (
      expr.name === "z" ||
      expr.name === "zod" ||
      expr.name.endsWith("Schema") ||
      schemaHelperImports.has(expr.name)
    );
  }

  if (expr.type === AST_NODE_TYPES.MemberExpression) {
    if (
      expr.object.type === AST_NODE_TYPES.Identifier &&
      (expr.object.name === "z" || expr.object.name === "zod")
    ) {
      return true;
    }
    if (
      !expr.computed &&
      expr.property.type === AST_NODE_TYPES.Identifier &&
      expr.property.name.endsWith("Schema")
    ) {
      return true;
    }
    return isZodExpression(expr.object, schemaHelperImports);
  }

  if (expr.type === AST_NODE_TYPES.CallExpression) {
    if (expr.callee.type === AST_NODE_TYPES.Identifier) {
      const lower = expr.callee.name.toLowerCase();
      if (
        lower.includes("zod") ||
        expr.callee.name.endsWith("Schema") ||
        schemaHelperImports.has(expr.callee.name)
      ) {
        return true;
      }
      // Schema combinator helpers like `listOf(z.enum(KINDS))` or `wrap(BaseSchema)`
      return expr.arguments.some(
        (arg) =>
          arg.type !== AST_NODE_TYPES.SpreadElement &&
          isZodExpression(arg, schemaHelperImports),
      );
    }
    if (expr.callee.type === AST_NODE_TYPES.MemberExpression) {
      return isZodExpression(expr.callee.object, schemaHelperImports);
    }
  }

  return false;
}

export const zodSchemaNaming = createRule({
  name: "zod-schema-naming",
  meta: {
    type: "suggestion",
    docs: {
      description: "Enforce PascalCase naming for Zod schema variables",
    },
    messages: {
      zodSchemaPascalCase:
        "Zod schema variables should use PascalCase naming convention. Found '{{name}}', expected PascalCase.",
      nonZodSchemaCamelCase:
        "Non-Zod variables ending with 'Schema' should use camelCase naming convention. Found '{{name}}', expected camelCase.",
    },
    schema: [],
  },
  create(context) {
    const schemaHelperImports = new Set<string>();

    return {
      ImportDeclaration(node) {
        const source = node.source.value.toLowerCase();
        if (!source.includes("schema") && !source.includes("zod")) {
          return;
        }
        for (const specifier of node.specifiers) {
          schemaHelperImports.add(specifier.local.name);
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type !== AST_NODE_TYPES.Identifier ||
          !node.init ||
          node.parent.kind !== "const"
        ) {
          return;
        }

        const varName = node.id.name;
        if (!varName.endsWith("Schema")) {
          return;
        }

        const annotatedZod =
          node.id.typeAnnotation != null &&
          isZodTypeNode(node.id.typeAnnotation.typeAnnotation);
        const isZod =
          annotatedZod || isZodExpression(node.init, schemaHelperImports);

        if (isZod && !isPascalCase(varName)) {
          context.report({
            node: node.id,
            messageId: "zodSchemaPascalCase",
            data: { name: varName },
          });
        } else if (!isZod && !isCamelCase(varName)) {
          context.report({
            node: node.id,
            messageId: "nonZodSchemaCamelCase",
            data: { name: varName },
          });
        }
      },
    };
  },
});
