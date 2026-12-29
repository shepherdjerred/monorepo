import ts from "typescript";

/** Bun's runtime scan drops type imports. AOT still resolves the direct
 * references in each source file it compiles, including import() types. */
export function aotTypeImports(
  file: string,
  text: string,
  runtime: readonly string[],
  scope: "workspace" | "relative" = "workspace",
): string[] {
  const imports = new Set<string>();
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const name = node.moduleSpecifier;
      if (name !== undefined && ts.isStringLiteral(name))
        imports.add(name.text);
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const name = node.argument.literal;
      if (ts.isStringLiteral(name)) imports.add(name.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  return [...imports].filter(
    (key) =>
      !key.startsWith("#") &&
      key.startsWith(".") === (scope === "relative") &&
      !runtime.includes(key),
  );
}
