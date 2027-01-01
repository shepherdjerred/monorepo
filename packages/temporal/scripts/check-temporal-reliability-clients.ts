import ts from "typescript";

export type ScriptClientFactoryViolation = {
  readonly file: string;
  readonly line: number;
  readonly rule: "script-ad-hoc-temporal-client";
  readonly detail: string;
};

type TemporalClientImports = {
  readonly temporalClientNames: ReadonlySet<string>;
  readonly temporalConnectionNames: ReadonlySet<string>;
  readonly temporalSdkNamespaces: ReadonlySet<string>;
};

function isExemptScriptPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  return (
    normalized === "temporal-client.ts" ||
    normalized.endsWith(".test.ts") ||
    normalized.includes("test-support.ts") ||
    normalized.startsWith("testing/") ||
    normalized.includes("/testing/") ||
    normalized === "check-temporal-reliability.ts" ||
    normalized.startsWith("check-temporal-reliability-")
  );
}

function lineNumber(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function collectNamedBindings(
  bindings: ts.NamedImports,
  temporalClientNames: Set<string>,
  temporalConnectionNames: Set<string>,
): void {
  for (const spec of bindings.elements) {
    const imported = (spec.propertyName ?? spec.name).text;
    if (imported === "Client") temporalClientNames.add(spec.name.text);
    if (imported === "Connection") temporalConnectionNames.add(spec.name.text);
  }
}

function collectTemporalClientImports(
  sf: ts.SourceFile,
): TemporalClientImports {
  const temporalClientNames = new Set<string>();
  const temporalConnectionNames = new Set<string>();
  const temporalSdkNamespaces = new Set<string>();
  for (const stmt of sf.statements) {
    if (
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier) ||
      stmt.moduleSpecifier.text !== "@temporalio/client"
    ) {
      continue;
    }
    const bindings = stmt.importClause?.namedBindings;
    if (bindings === undefined) continue;
    if (ts.isNamespaceImport(bindings)) {
      temporalSdkNamespaces.add(bindings.name.text);
    } else if (ts.isNamedImports(bindings)) {
      collectNamedBindings(
        bindings,
        temporalClientNames,
        temporalConnectionNames,
      );
    }
  }
  return {
    temporalClientNames,
    temporalConnectionNames,
    temporalSdkNamespaces,
  };
}

function matchConnectionFactoryCall(
  expr: ts.Expression,
  imports: TemporalClientImports,
): "connect" | "lazy" | undefined {
  if (!ts.isPropertyAccessExpression(expr)) return undefined;
  const method = expr.name.text;
  if (method !== "connect" && method !== "lazy") return undefined;
  if (
    ts.isIdentifier(expr.expression) &&
    imports.temporalConnectionNames.has(expr.expression.text)
  ) {
    return method;
  }
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isIdentifier(expr.expression.expression) &&
    imports.temporalSdkNamespaces.has(expr.expression.expression.text) &&
    expr.expression.name.text === "Connection"
  ) {
    return method;
  }
  return undefined;
}

function isTemporalClientNew(
  expr: ts.Expression,
  imports: TemporalClientImports,
): boolean {
  if (ts.isIdentifier(expr) && imports.temporalClientNames.has(expr.text)) {
    return true;
  }
  return (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    imports.temporalSdkNamespaces.has(expr.expression.text) &&
    expr.name.text === "Client"
  );
}

function checkScriptClientSource(
  file: string,
  source: string,
): ScriptClientFactoryViolation[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const imports = collectTemporalClientImports(sf);
  if (
    imports.temporalClientNames.size === 0 &&
    imports.temporalConnectionNames.size === 0 &&
    imports.temporalSdkNamespaces.size === 0
  ) {
    return [];
  }
  const violations: ScriptClientFactoryViolation[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const method = matchConnectionFactoryCall(node.expression, imports);
      if (method !== undefined) {
        violations.push({
          file,
          line: lineNumber(sf, node),
          rule: "script-ad-hoc-temporal-client",
          detail: `Script calls Connection.${method}() directly; use withTemporalClient / connectIsolatedTemporal from #scripts/temporal-client.ts or withTemporalOperatorClient from @shepherdjerred/script-kit/temporal-replay.ts instead`,
        });
      }
    } else if (
      ts.isNewExpression(node) &&
      isTemporalClientNew(node.expression, imports)
    ) {
      violations.push({
        file,
        line: lineNumber(sf, node),
        rule: "script-ad-hoc-temporal-client",
        detail:
          "Script constructs new Client() directly; use withTemporalClient / createTemporalClientForConnection from #scripts/temporal-client.ts or withTemporalOperatorClient from @shepherdjerred/script-kit/temporal-replay.ts instead",
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

export async function findScriptClientFactoryViolations(
  roots: readonly string[],
): Promise<ScriptClientFactoryViolation[]> {
  const violations: ScriptClientFactoryViolation[] = [];
  for (const root of roots) {
    const glob = new Bun.Glob("**/*.ts");
    for await (const relativePath of glob.scan({
      cwd: root,
      onlyFiles: true,
    })) {
      if (isExemptScriptPath(relativePath)) continue;
      const file = `${root}/${relativePath}`;
      const source = await Bun.file(file).text();
      violations.push(...checkScriptClientSource(file, source));
    }
  }
  return violations;
}
