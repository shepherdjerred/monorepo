import { existsSync } from "node:fs";
import path from "node:path";
import type { TSESTree } from "@typescript-eslint/utils";
import { AST_NODE_TYPES, ESLintUtils } from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

const packageDirCache = new Map<string, string | null>();

function findNearestPackageDir(startDir: string): string | null {
  const cached = packageDirCache.get(startDir);
  if (cached !== undefined) {
    return cached;
  }

  let current = path.resolve(startDir);
  const visited: string[] = [];

  for (;;) {
    const hit = packageDirCache.get(current);
    if (hit !== undefined) {
      for (const dir of visited) {
        packageDirCache.set(dir, hit);
      }
      return hit;
    }

    visited.push(current);
    if (existsSync(path.join(current, "package.json"))) {
      for (const dir of visited) {
        packageDirCache.set(dir, current);
      }
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      for (const dir of visited) {
        packageDirCache.set(dir, null);
      }
      return null;
    }
    current = parent;
  }
}

export const noRelativePackages = createRule({
  name: "no-relative-packages",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow relative imports that cross into another workspace package",
    },
    messages: {
      relativePackageImport:
        "Relative import '{{specifier}}' crosses package boundary into '{{targetDir}}'. Import the package by its workspace name instead.",
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename;
    if (!filename || filename === "<input>" || !path.isAbsolute(filename)) {
      return {};
    }

    const fileDir = path.dirname(filename);
    const currentPkgDir = findNearestPackageDir(fileDir);
    if (currentPkgDir === null) {
      return {};
    }
    const resolvedCurrentPkgDir: string = currentPkgDir;

    function checkSource(
      source: TSESTree.StringLiteral | null | undefined,
    ): void {
      if (!source || !source.value.startsWith("..")) {
        return;
      }

      const resolvedTarget = path.resolve(fileDir, source.value);
      const targetSearchDir = existsSync(resolvedTarget)
        ? resolvedTarget
        : path.dirname(resolvedTarget);
      const targetPkgDir = findNearestPackageDir(targetSearchDir);

      if (targetPkgDir !== null && targetPkgDir !== resolvedCurrentPkgDir) {
        context.report({
          node: source,
          messageId: "relativePackageImport",
          data: {
            specifier: source.value,
            targetDir: path.relative(resolvedCurrentPkgDir, targetPkgDir),
          },
        });
      }
    }

    return {
      ImportDeclaration(node) {
        checkSource(node.source);
      },
      ExportNamedDeclaration(node) {
        checkSource(node.source);
      },
      ExportAllDeclaration(node) {
        checkSource(node.source);
      },
      ImportExpression(node) {
        if (
          node.source.type === AST_NODE_TYPES.Literal &&
          typeof node.source.value === "string"
        ) {
          checkSource(node.source);
        }
      },
    };
  },
});
