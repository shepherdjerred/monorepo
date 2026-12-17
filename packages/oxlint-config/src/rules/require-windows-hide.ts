import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

const CHILD_PROCESS_SPECIFIERS = new Set([
  "node:child_process",
  "child_process",
]);

const CHILD_PROCESS_FUNCTIONS = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
]);

const HAS_OPTIONAL_ARGS = new Set([
  "spawn",
  "spawnSync",
  "execFile",
  "execFileSync",
]);

const HAS_CALLBACK = new Set(["exec", "execFile"]);

function isCallbackArgument(node: TSESTree.CallExpressionArgument): boolean {
  return (
    node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    node.type === AST_NODE_TYPES.FunctionExpression ||
    (node.type === AST_NODE_TYPES.Identifier &&
      /^(?:cb|callback|onDone|handler)$/iu.test(node.name))
  );
}

function isArrayLikeArgument(node: TSESTree.CallExpressionArgument): boolean {
  return (
    node.type === AST_NODE_TYPES.ArrayExpression ||
    (node.type === AST_NODE_TYPES.Identifier &&
      /args|argv|cmd|command|flags/iu.test(node.name))
  );
}

function findWindowsHideProperty(
  obj: TSESTree.ObjectExpression,
): TSESTree.Property | null {
  for (const prop of obj.properties) {
    if (prop.type !== AST_NODE_TYPES.Property) continue;
    if (
      (prop.key.type === AST_NODE_TYPES.Identifier &&
        !prop.computed &&
        prop.key.name === "windowsHide") ||
      (prop.key.type === AST_NODE_TYPES.Literal &&
        prop.key.value === "windowsHide")
    ) {
      return prop;
    }
  }
  return null;
}

function fixInsertWindowsHideIntoObject(
  fixer: TSESLint.RuleFixer,
  sourceCode: Readonly<TSESLint.SourceCode>,
  obj: TSESTree.ObjectExpression,
): TSESLint.RuleFix {
  const lastProp = obj.properties.at(-1);
  if (lastProp === undefined) {
    return fixer.replaceText(obj, "{ windowsHide: true }");
  }
  const text = sourceCode.getText(obj);
  const fullText = sourceCode.getText();
  const afterLast = fullText.slice(lastProp.range[1], obj.range[1] - 1);
  const hasTrailingComma = afterLast.trimStart().startsWith(",");

  if (text.includes("\n")) {
    const lineStart = fullText.lastIndexOf("\n", lastProp.range[0]) + 1;
    const indentMatch = /^[ \t]*/u.exec(
      fullText.slice(lineStart, lastProp.range[0]),
    );
    const indent = indentMatch?.[0] ?? "  ";
    if (hasTrailingComma) {
      const commaIndex = lastProp.range[1] + afterLast.indexOf(",");
      return fixer.insertTextAfterRange(
        [commaIndex, commaIndex + 1],
        `\n${indent}windowsHide: true,`,
      );
    }
    return fixer.insertTextAfter(lastProp, `,\n${indent}windowsHide: true,`);
  }

  if (hasTrailingComma) {
    const commaIndex = lastProp.range[1] + afterLast.indexOf(",");
    return fixer.insertTextAfterRange(
      [commaIndex, commaIndex + 1],
      " windowsHide: true",
    );
  }
  return fixer.insertTextAfter(lastProp, ", windowsHide: true");
}

export const requireWindowsHide = createRule({
  name: "require-windows-hide",
  meta: {
    type: "problem",
    fixable: "code",
    docs: {
      description:
        "Require `windowsHide: true` on every `Bun.spawn`, `Bun.spawnSync`, and `node:child_process` " +
        "call so background/detached processes never open visible Windows Terminal or conhost windows.",
    },
    messages: {
      missingWindowsHide:
        "Subprocess calls must set `windowsHide: true` to prevent visible Windows Terminal / conhost windows from popping up on Windows.",
      explicitWindowsHideFalse:
        "Setting `windowsHide: false` can open a visible terminal window on Windows. Keep `windowsHide: true` or add an explicit suppression with a reason if a visible console is truly required.",
      nonLiteralOptions:
        "Pass an options object with `windowsHide: true` (for example `{ ...options, windowsHide: true }`) so Windows console suppression is statically guaranteed.",
    },
    schema: [],
  },
  defaultOptions: [],
  create(context) {
    const sourceCode = context.sourceCode;
    const cpNamed = new Map<string, string>();
    const cpNamespaces = new Set<string>();

    function checkOptionsObject(obj: TSESTree.ObjectExpression): void {
      const prop = findWindowsHideProperty(obj);
      if (prop === null) {
        context.report({
          node: obj,
          messageId: "missingWindowsHide",
          fix: (fixer) =>
            fixInsertWindowsHideIntoObject(fixer, sourceCode, obj),
        });
        return;
      }
      if (
        prop.value.type === AST_NODE_TYPES.Literal &&
        prop.value.value === false
      ) {
        context.report({
          node: prop,
          messageId: "explicitWindowsHideFalse",
        });
        return;
      }
      if (!(
        prop.value.type === AST_NODE_TYPES.Literal && prop.value.value === true
      )) {
        context.report({
          node: prop,
          messageId: "missingWindowsHide",
        });
      }
    }

    function checkOptionsArg(
      call: TSESTree.CallExpression,
      optionsArg: TSESTree.CallExpressionArgument | undefined,
      insertAfterNode: TSESTree.CallExpressionArgument,
    ): void {
      if (optionsArg === undefined) {
        context.report({
          node: call,
          messageId: "missingWindowsHide",
          fix: (fixer) =>
            fixer.insertTextAfter(insertAfterNode, ", { windowsHide: true }"),
        });
        return;
      }
      if (optionsArg.type === AST_NODE_TYPES.ObjectExpression) {
        checkOptionsObject(optionsArg);
        return;
      }
      context.report({
        node: optionsArg,
        messageId: "nonLiteralOptions",
      });
    }

    return {
      ImportDeclaration(node: TSESTree.ImportDeclaration) {
        if (!CHILD_PROCESS_SPECIFIERS.has(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
            const imported =
              specifier.imported.type === AST_NODE_TYPES.Identifier
                ? specifier.imported.name
                : specifier.imported.value;
            if (CHILD_PROCESS_FUNCTIONS.has(imported)) {
              cpNamed.set(specifier.local.name, imported);
            }
          } else if (
            specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
            specifier.type === AST_NODE_TYPES.ImportDefaultSpecifier
          ) {
            cpNamespaces.add(specifier.local.name);
          }
        }
      },

      CallExpression(node: TSESTree.CallExpression) {
        const { callee } = node;

        // 1. Bun.spawn / Bun.spawnSync
        if (
          callee.type === AST_NODE_TYPES.MemberExpression &&
          !callee.computed &&
          callee.object.type === AST_NODE_TYPES.Identifier &&
          callee.object.name === "Bun" &&
          callee.property.type === AST_NODE_TYPES.Identifier &&
          (callee.property.name === "spawn" ||
            callee.property.name === "spawnSync")
        ) {
          const first = node.arguments[0];
          if (first === undefined) return;
          if (node.arguments.length === 1) {
            if (first.type === AST_NODE_TYPES.ObjectExpression) {
              checkOptionsObject(first);
            } else {
              checkOptionsArg(node, undefined, first);
            }
            return;
          }
          checkOptionsArg(node, node.arguments[1], first);
          return;
        }

        // 2. node:child_process calls
        let cpFunction: string | null = null;
        if (callee.type === AST_NODE_TYPES.Identifier) {
          cpFunction = cpNamed.get(callee.name) ?? null;
        } else if (
          callee.type === AST_NODE_TYPES.MemberExpression &&
          !callee.computed &&
          callee.object.type === AST_NODE_TYPES.Identifier &&
          cpNamespaces.has(callee.object.name) &&
          callee.property.type === AST_NODE_TYPES.Identifier &&
          CHILD_PROCESS_FUNCTIONS.has(callee.property.name)
        ) {
          cpFunction = callee.property.name;
        }

        if (cpFunction === null || node.arguments.length === 0) return;

        const args = node.arguments;
        const lastArg = args.at(-1);
        const hasCallback =
          HAS_CALLBACK.has(cpFunction) &&
          args.length >= 2 &&
          lastArg !== undefined &&
          isCallbackArgument(lastArg);
        const effectiveArgs = hasCallback ? args.slice(0, -1) : args;
        const arg0 = effectiveArgs[0];
        if (arg0 === undefined) return;

        if (HAS_OPTIONAL_ARGS.has(cpFunction)) {
          if (effectiveArgs.length === 1) {
            checkOptionsArg(node, undefined, arg0);
            return;
          }
          const arg1 = effectiveArgs[1];
          if (arg1 === undefined) return;
          if (effectiveArgs.length === 2) {
            if (arg1.type === AST_NODE_TYPES.ObjectExpression) {
              checkOptionsObject(arg1);
            } else if (isArrayLikeArgument(arg1)) {
              checkOptionsArg(node, undefined, arg1);
            } else {
              context.report({
                node: arg1,
                messageId: "nonLiteralOptions",
              });
            }
            return;
          }
          checkOptionsArg(node, effectiveArgs[2], arg1);
          return;
        }

        // exec / execSync: (command, options?, callback?)
        if (effectiveArgs.length === 1) {
          checkOptionsArg(node, undefined, arg0);
        } else {
          checkOptionsArg(node, effectiveArgs[1], arg0);
        }
      },
    };
  },
});
