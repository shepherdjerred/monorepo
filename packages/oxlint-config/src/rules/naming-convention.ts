import type { TSESTree } from "@typescript-eslint/utils";
import { AST_NODE_TYPES, ESLintUtils } from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

type FormatName = "camelCase" | "PascalCase" | "UPPER_CASE";

type CheckOptions = {
  formats: FormatName[];
  allowLeadingUnderscore: boolean;
  allowTrailingUnderscore: boolean;
  selectorLabel: string;
};

function stripUnderscores(
  name: string,
  allowLeading: boolean,
  allowTrailing: boolean,
): string | null {
  let result = name;
  if (result.startsWith("_")) {
    if (!allowLeading) {
      return null;
    }
    result = result.slice(1);
  }
  if (result.endsWith("_") && result.length > 0) {
    if (!allowTrailing) {
      return null;
    }
    result = result.slice(0, -1);
  }
  return result;
}

function matchesFormat(name: string, format: FormatName): boolean {
  if (name.length === 0) {
    return true;
  }
  switch (format) {
    case "camelCase": {
      return /^[a-z][a-zA-Z0-9]*$/.test(name);
    }
    case "PascalCase": {
      return /^[A-Z][a-zA-Z0-9]*$/.test(name);
    }
    case "UPPER_CASE": {
      return /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/.test(name);
    }
  }
}

function collectBindingIdentifiers(
  pattern:
    | TSESTree.BindingName
    | TSESTree.Parameter
    | TSESTree.DestructuringPattern,
  out: TSESTree.Identifier[],
): void {
  switch (pattern.type) {
    case AST_NODE_TYPES.Identifier: {
      out.push(pattern);
      break;
    }
    case AST_NODE_TYPES.AssignmentPattern: {
      collectBindingIdentifiers(pattern.left, out);
      break;
    }
    case AST_NODE_TYPES.RestElement: {
      collectBindingIdentifiers(pattern.argument, out);
      break;
    }
    case AST_NODE_TYPES.ArrayPattern: {
      for (const element of pattern.elements) {
        if (element !== null) {
          collectBindingIdentifiers(element, out);
        }
      }
      break;
    }
    case AST_NODE_TYPES.ObjectPattern: {
      for (const prop of pattern.properties) {
        if (prop.type === AST_NODE_TYPES.RestElement) {
          collectBindingIdentifiers(prop.argument, out);
        } else {
          collectBindingIdentifiers(prop.value, out);
        }
      }
      break;
    }
    case AST_NODE_TYPES.TSParameterProperty: {
      collectBindingIdentifiers(pattern.parameter, out);
      break;
    }
    case AST_NODE_TYPES.MemberExpression:
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
    case AST_NODE_TYPES.TSSatisfiesExpression:
    case AST_NODE_TYPES.TSTypeAssertion: {
      break;
    }
  }
}

export const namingConvention = createRule({
  name: "naming-convention",
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Enforce consistent naming conventions for functions, variables, parameters, types, and enum members",
    },
    messages: {
      invalidName:
        "{{selectorLabel}} name `{{name}}` must match one of the following formats: {{formats}}",
    },
    schema: [],
  },
  create(context) {
    function checkIdentifier(
      node: TSESTree.Identifier,
      options: CheckOptions,
    ): void {
      const stripped = stripUnderscores(
        node.name,
        options.allowLeadingUnderscore,
        options.allowTrailingUnderscore,
      );
      if (
        stripped !== null &&
        options.formats.some((fmt) => matchesFormat(stripped, fmt))
      ) {
        return;
      }
      context.report({
        node,
        messageId: "invalidName",
        data: {
          selectorLabel: options.selectorLabel,
          name: node.name,
          formats: options.formats.join(", "),
        },
      });
    }

    function checkParams(params: TSESTree.Parameter[]): void {
      const ids: TSESTree.Identifier[] = [];
      for (const param of params) {
        if (param.type === AST_NODE_TYPES.Identifier && param.name === "this") {
          continue;
        }
        collectBindingIdentifiers(param, ids);
      }
      for (const id of ids) {
        checkIdentifier(id, {
          formats: ["camelCase"],
          allowLeadingUnderscore: true,
          allowTrailingUnderscore: false,
          selectorLabel: "Parameter",
        });
      }
    }

    function checkTypeLike(id: TSESTree.Identifier | null | undefined): void {
      if (!id) {
        return;
      }
      checkIdentifier(id, {
        formats: ["PascalCase"],
        allowLeadingUnderscore: false,
        allowTrailingUnderscore: false,
        selectorLabel: "Type",
      });
    }

    return {
      FunctionDeclaration(node) {
        if (node.id) {
          checkIdentifier(node.id, {
            formats: ["camelCase", "PascalCase"],
            allowLeadingUnderscore: true,
            allowTrailingUnderscore: true,
            selectorLabel: "Function",
          });
        }
        checkParams(node.params);
      },
      FunctionExpression(node) {
        checkParams(node.params);
      },
      ArrowFunctionExpression(node) {
        checkParams(node.params);
      },
      TSDeclareFunction(node) {
        if (node.id) {
          checkIdentifier(node.id, {
            formats: ["camelCase", "PascalCase"],
            allowLeadingUnderscore: true,
            allowTrailingUnderscore: true,
            selectorLabel: "Function",
          });
        }
        checkParams(node.params);
      },
      TSFunctionType(node) {
        checkParams(node.params);
      },
      TSMethodSignature(node) {
        checkParams(node.params);
      },
      VariableDeclarator(node) {
        const isConst = node.parent.kind === "const";
        const ids: TSESTree.Identifier[] = [];
        collectBindingIdentifiers(node.id, ids);
        for (const id of ids) {
          if (id.name.endsWith("Schema")) {
            continue;
          }
          checkIdentifier(id, {
            formats: isConst
              ? ["camelCase", "UPPER_CASE", "PascalCase"]
              : ["camelCase"],
            allowLeadingUnderscore: true,
            allowTrailingUnderscore: true,
            selectorLabel: "Variable",
          });
        }
      },
      ClassDeclaration(node) {
        checkTypeLike(node.id);
      },
      ClassExpression(node) {
        checkTypeLike(node.id);
      },
      TSInterfaceDeclaration(node) {
        checkTypeLike(node.id);
      },
      TSTypeAliasDeclaration(node) {
        checkTypeLike(node.id);
      },
      TSEnumDeclaration(node) {
        checkTypeLike(node.id);
      },
      TSTypeParameter(node) {
        checkTypeLike(node.name);
      },
      TSEnumMember(node) {
        if (node.id.type === AST_NODE_TYPES.Identifier) {
          checkIdentifier(node.id, {
            formats: ["PascalCase", "UPPER_CASE"],
            allowLeadingUnderscore: false,
            allowTrailingUnderscore: false,
            selectorLabel: "Enum member",
          });
        }
      },
    };
  },
});
