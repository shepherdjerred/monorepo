import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";

/** The local names React's exports are reachable through in one file. */
export type ReactBindings = {
  /** `import { useEffect } from "react"`: local name to React's name. */
  named: ReadonlyMap<string, string>;
  /** `import React from "react"` and `import * as React from "react"`. */
  namespaces: ReadonlySet<string>;
};

function importedName(specifier: TSESTree.ImportSpecifier): string {
  return specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;
}

/** Collect a file's value imports from `react`, including aliased ones. */
export function collectReactBindings(program: TSESTree.Program): ReactBindings {
  const named = new Map<string, string>();
  const namespaces = new Set<string>();
  const specifiers = program.body.flatMap((statement) =>
    statement.type === AST_NODE_TYPES.ImportDeclaration &&
    statement.source.value === "react" &&
    statement.importKind !== "type"
      ? statement.specifiers
      : [],
  );
  for (const specifier of specifiers) {
    if (specifier.type !== AST_NODE_TYPES.ImportSpecifier) {
      namespaces.add(specifier.local.name);
    } else if (specifier.importKind !== "type") {
      named.set(specifier.local.name, importedName(specifier));
    }
  }
  return { named, namespaces };
}

/** React's name for the export a callee refers to, or undefined for others. */
export function reactExportOf(
  callee: TSESTree.Expression,
  bindings: ReactBindings,
): string | undefined {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return bindings.named.get(callee.name);
  }
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    bindings.namespaces.has(callee.object.name) &&
    callee.property.type === AST_NODE_TYPES.Identifier
  ) {
    return callee.property.name;
  }
  return undefined;
}
