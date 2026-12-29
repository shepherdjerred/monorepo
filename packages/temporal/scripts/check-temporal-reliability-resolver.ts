import path from "node:path";
import ts from "typescript";

export type WorkflowTarget = {
  readonly file: string;
  readonly symbol: string;
};

type ImportTarget = {
  readonly modulePath: string;
  readonly importedName: string;
};

export type ResolverContext = {
  readonly workflowsRoot: string;
  readonly sourceCache: Map<string, ts.SourceFile>;
};

type StepContext = {
  readonly imports: ReadonlyMap<string, ImportTarget>;
  readonly ctx: ResolverContext;
  readonly depth: number;
};

function resolveModulePath(
  fromFile: string,
  specifier: string,
  workflowsRoot: string,
): string | undefined {
  if (specifier.startsWith(".")) {
    return path.resolve(path.dirname(fromFile), specifier);
  }
  if (specifier.startsWith("#workflows/")) {
    return path.resolve(workflowsRoot, specifier.slice("#workflows/".length));
  }
  if (specifier.startsWith("#")) {
    return path.resolve(workflowsRoot, "..", specifier.slice(1));
  }
  return undefined;
}

function addImportBindings(
  bindings: ts.NamedImportBindings,
  resolved: string,
  imports: Map<string, ImportTarget>,
): void {
  if (ts.isNamespaceImport(bindings)) {
    imports.set(bindings.name.text, {
      modulePath: resolved,
      importedName: "*",
    });
    return;
  }
  for (const element of bindings.elements) {
    imports.set(element.name.text, {
      modulePath: resolved,
      importedName: (element.propertyName ?? element.name).text,
    });
  }
}

function collectImports(
  sf: ts.SourceFile,
  file: string,
  workflowsRoot: string,
): Map<string, ImportTarget> {
  const imports = new Map<string, ImportTarget>();
  for (const stmt of sf.statements) {
    if (
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier) ||
      stmt.importClause?.namedBindings === undefined
    ) {
      continue;
    }
    const resolved = resolveModulePath(
      file,
      stmt.moduleSpecifier.text,
      workflowsRoot,
    );
    if (resolved !== undefined) {
      addImportBindings(stmt.importClause.namedBindings, resolved, imports);
    }
  }
  return imports;
}

function hasExportModifier(node: ts.HasModifiers): boolean {
  return (
    ts
      .getModifiers(node)
      ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false
  );
}

function matchReferencedImport(
  node: ts.Node,
  imports: ReadonlyMap<string, ImportTarget>,
): WorkflowTarget | undefined {
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const imp = imports.get(node.expression.text);
    if (imp !== undefined) {
      return { file: imp.modulePath, symbol: node.name.text };
    }
  }
  if (ts.isIdentifier(node)) {
    const imp = imports.get(node.text);
    if (imp !== undefined && imp.importedName !== "*") {
      return { file: imp.modulePath, symbol: imp.importedName };
    }
  }
  return undefined;
}

function findReferencedImport(
  node: ts.Node,
  imports: ReadonlyMap<string, ImportTarget>,
): WorkflowTarget | undefined {
  let found: WorkflowTarget | undefined;
  const visit = (current: ts.Node): void => {
    if (found !== undefined) return;
    found = matchReferencedImport(current, imports);
    if (found === undefined) ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

/** The export an identifier in `file` was imported from, if resolvable. */
export function resolveReferencedExport(
  node: ts.Identifier,
  file: string,
  sf: ts.SourceFile,
  ctx: ResolverContext,
): WorkflowTarget | undefined {
  return matchReferencedImport(
    node,
    collectImports(sf, file, ctx.workflowsRoot),
  );
}

export async function loadSourceFile(
  file: string,
  cache: Map<string, ts.SourceFile>,
): Promise<ts.SourceFile | undefined> {
  const cached = cache.get(file);
  if (cached !== undefined) return cached;
  const bunFile = Bun.file(file);
  if (!(await bunFile.exists())) return undefined;
  const sf = ts.createSourceFile(
    file,
    await bunFile.text(),
    ts.ScriptTarget.Latest,
    true,
  );
  cache.set(file, sf);
  return sf;
}

async function resolveReExportStatement(
  stmt: ts.ExportDeclaration,
  target: WorkflowTarget,
  step: StepContext,
): Promise<WorkflowTarget | undefined> {
  if (
    stmt.moduleSpecifier === undefined ||
    !ts.isStringLiteral(stmt.moduleSpecifier) ||
    stmt.exportClause === undefined ||
    !ts.isNamedExports(stmt.exportClause)
  ) {
    return undefined;
  }
  const match = stmt.exportClause.elements.find(
    (el) => el.name.text === target.symbol,
  );
  if (match === undefined) return undefined;
  const nextFile = resolveModulePath(
    target.file,
    stmt.moduleSpecifier.text,
    step.ctx.workflowsRoot,
  );
  if (nextFile === undefined) return undefined;
  return await resolveExportedSymbol(
    { file: nextFile, symbol: (match.propertyName ?? match.name).text },
    step.ctx,
    step.depth + 1,
  );
}

async function resolveFunctionStatement(
  stmt: ts.FunctionDeclaration,
  target: WorkflowTarget,
  step: StepContext,
): Promise<WorkflowTarget | undefined> {
  if (stmt.name?.text !== target.symbol || !hasExportModifier(stmt)) {
    return undefined;
  }
  const body = stmt.body;
  const forwarded =
    body?.statements.length === 1
      ? findReferencedImport(body, step.imports)
      : undefined;
  if (forwarded === undefined) return target;
  return (
    (await resolveExportedSymbol(forwarded, step.ctx, step.depth + 1)) ?? target
  );
}

function findObjectPropertyMatch(
  initializer: ts.ObjectLiteralExpression,
  symbol: string,
): boolean {
  return initializer.properties.some(
    (prop) =>
      (ts.isShorthandPropertyAssignment(prop) && prop.name.text === symbol) ||
      (ts.isPropertyAssignment(prop) &&
        ts.isIdentifier(prop.name) &&
        prop.name.text === symbol),
  );
}

function findMatchingExportedObjectDecl(
  sf: ts.SourceFile,
  exportedName: string,
  targetSymbol: string,
): ts.VariableDeclaration | undefined {
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt) || !hasExportModifier(stmt)) continue;
    const match = stmt.declarationList.declarations.find(
      (decl) =>
        ts.isIdentifier(decl.name) &&
        decl.name.text === exportedName &&
        decl.initializer !== undefined &&
        ts.isObjectLiteralExpression(decl.initializer) &&
        findObjectPropertyMatch(decl.initializer, targetSymbol),
    );
    if (match !== undefined) return match;
  }
  return undefined;
}

async function resolveFromExportedObject(
  candidate: WorkflowTarget,
  targetSymbol: string,
  ctx: ResolverContext,
  depth: number,
): Promise<WorkflowTarget | undefined> {
  const direct = await resolveExportedSymbol(
    { file: candidate.file, symbol: targetSymbol },
    ctx,
    depth,
  );
  if (direct !== undefined) return direct;
  const sf = await loadSourceFile(candidate.file, ctx.sourceCache);
  if (sf === undefined) return undefined;
  if (
    findMatchingExportedObjectDecl(sf, candidate.symbol, targetSymbol) ===
    undefined
  ) {
    return undefined;
  }
  const imp = collectImports(sf, candidate.file, ctx.workflowsRoot).get(
    targetSymbol,
  );
  if (imp === undefined) return undefined;
  return await resolveExportedSymbol(
    { file: imp.modulePath, symbol: imp.importedName },
    ctx,
    depth + 1,
  );
}

async function resolveSpreadExport(
  initializer: ts.ObjectLiteralExpression,
  targetSymbol: string,
  step: StepContext,
): Promise<WorkflowTarget | undefined> {
  for (const prop of initializer.properties) {
    if (!ts.isSpreadAssignment(prop) || !ts.isIdentifier(prop.expression)) {
      continue;
    }
    const imp = step.imports.get(prop.expression.text);
    if (imp === undefined) continue;
    const found = await resolveFromExportedObject(
      {
        file: imp.modulePath,
        symbol: imp.importedName === "*" ? targetSymbol : imp.importedName,
      },
      targetSymbol,
      step.ctx,
      step.depth + 1,
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

async function resolveExportedVariable(
  stmt: ts.VariableStatement,
  target: WorkflowTarget,
  step: StepContext,
): Promise<WorkflowTarget | undefined> {
  for (const decl of stmt.declarationList.declarations) {
    if (decl.initializer === undefined) continue;
    if (ts.isIdentifier(decl.name) && decl.name.text === target.symbol) {
      const forwarded = findReferencedImport(decl.initializer, step.imports);
      if (forwarded === undefined) return target;
      return (
        (await resolveExportedSymbol(forwarded, step.ctx, step.depth + 1)) ??
        target
      );
    }
    if (
      ts.isObjectBindingPattern(decl.name) &&
      ts.isObjectLiteralExpression(decl.initializer) &&
      decl.name.elements.some(
        (el) => ts.isIdentifier(el.name) && el.name.text === target.symbol,
      )
    ) {
      const found = await resolveSpreadExport(
        decl.initializer,
        target.symbol,
        step,
      );
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

async function resolveStatementExport(
  stmt: ts.Statement,
  target: WorkflowTarget,
  step: StepContext,
): Promise<WorkflowTarget | undefined> {
  if (ts.isExportDeclaration(stmt)) {
    return await resolveReExportStatement(stmt, target, step);
  }
  if (ts.isFunctionDeclaration(stmt)) {
    return await resolveFunctionStatement(stmt, target, step);
  }
  if (ts.isVariableStatement(stmt) && hasExportModifier(stmt)) {
    return await resolveExportedVariable(stmt, target, step);
  }
  return undefined;
}

export async function resolveExportedSymbol(
  target: WorkflowTarget,
  ctx: ResolverContext,
  depth = 0,
): Promise<WorkflowTarget | undefined> {
  if (depth > 8) return undefined;
  const sf = await loadSourceFile(target.file, ctx.sourceCache);
  if (sf === undefined) return undefined;
  const step: StepContext = {
    imports: collectImports(sf, target.file, ctx.workflowsRoot),
    ctx,
    depth,
  };
  for (const stmt of sf.statements) {
    const resolved = await resolveStatementExport(stmt, target, step);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}
