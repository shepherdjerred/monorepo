import { AST_NODE_TYPES as T, type TSESTree } from "@typescript-eslint/utils";
import { checkTypeAlias } from "./type-checks.js";

type ImportBinding = {
  source: string;
  kind: "named" | "default" | "namespace";
  firstParty: boolean;
};

type RuleState = {
  isEntryPoint: boolean;
  detectAliases: boolean;
  isFirstParty: (source: string) => boolean;
  imports: Map<string, ImportBinding>;
  localDeclarations: Set<string>;
  identityFunctions: Set<string>;
  nonExportedTypeAliases: Map<string, TSESTree.TSTypeAliasDeclaration>;
  report: (
    node: TSESTree.Node,
    messageId:
      | "noExportNamed"
      | "noReExportImported"
      | "aliasDestructure"
      | "aliasEmptySubclass"
      | "passThroughWrapper",
    data?: Record<string, string>,
  ) => void;
  reportAlias: (
    node: TSESTree.Node,
    messageId:
      | "aliasNamespaceMember"
      | "aliasQualifiedType"
      | "aliasIdentityCall"
      | "aliasIdentityType",
    name: string,
    source: string,
  ) => void;
};

function unwrap(node: TSESTree.Expression): TSESTree.Expression {
  let cur = node;
  while (
    cur.type === T.TSSatisfiesExpression ||
    cur.type === T.TSNonNullExpression
  )
    cur = cur.expression;
  return cur;
}

function getNsMember(
  node: TSESTree.Expression,
  imports: ReadonlyMap<string, ImportBinding>,
): { binding: ImportBinding; memberName: string } | null {
  if (
    node.type !== T.MemberExpression ||
    node.computed ||
    node.object.type !== T.Identifier ||
    node.property.type !== T.Identifier
  )
    return null;
  const binding = imports.get(node.object.name);
  return binding?.kind === "namespace" && binding.firstParty
    ? { binding, memberName: node.property.name }
    : null;
}

function firstPartyRef(
  node: TSESTree.Expression,
  imports: ReadonlyMap<string, ImportBinding>,
): { source: string; callee: string } | null {
  const expr = unwrap(node);
  if (expr.type === T.Identifier) {
    const b = imports.get(expr.name);
    return b?.firstParty === true
      ? { source: b.source, callee: expr.name }
      : null;
  }
  const m = getNsMember(expr, imports);
  return m !== null &&
    expr.type === T.MemberExpression &&
    expr.object.type === T.Identifier
    ? {
        source: m.binding.source,
        callee: `${expr.object.name}.${m.memberName}`,
      }
    : null;
}

function countBindings(
  p: TSESTree.BindingName | TSESTree.DestructuringPattern,
): number {
  if (p.type === T.Identifier) return 1;
  if (p.type === T.ObjectPattern) {
    return p.properties.reduce(
      (s, prop) =>
        s +
        countBindings(prop.type === T.RestElement ? prop.argument : prop.value),
      0,
    );
  }
  if (p.type === T.ArrayPattern)
    return p.elements.reduce(
      (s, el) => (el === null ? s : s + countBindings(el)),
      0,
    );
  if (p.type === T.AssignmentPattern) return countBindings(p.left);
  return p.type === T.RestElement ? countBindings(p.argument) : 0;
}

function unwrapCall(
  expr: TSESTree.Expression | null,
): TSESTree.CallExpression | null {
  if (expr === null) return null;
  if (expr.type === T.CallExpression) return expr;
  return expr.type === T.AwaitExpression &&
    expr.argument.type === T.CallExpression
    ? expr.argument
    : null;
}

function singleCall(
  body: TSESTree.BlockStatement | TSESTree.Expression,
): TSESTree.CallExpression | null {
  if (body.type !== T.BlockStatement) return unwrapCall(body);
  if (body.body.length !== 1) return null;
  const stmt = body.body[0];
  return unwrapCall(
    stmt?.type === T.ReturnStatement
      ? stmt.argument
      : stmt?.type === T.ExpressionStatement
        ? stmt.expression
        : null,
  );
}

function forwardsParams(
  params: readonly TSESTree.Parameter[],
  args: readonly TSESTree.CallExpressionArgument[],
): boolean {
  if (params.length === 1 && args.length === 1) {
    const [p0, a0] = [params[0], args[0]];
    if (
      p0?.type === T.RestElement &&
      p0.argument.type === T.Identifier &&
      a0?.type === T.SpreadElement &&
      a0.argument.type === T.Identifier &&
      a0.argument.name === p0.argument.name
    ) {
      return true;
    }
  }
  return (
    params.length === args.length &&
    params.every((p, i) => {
      const a = args[i];
      return (
        p.type === T.Identifier && a?.type === T.Identifier && a.name === p.name
      );
    })
  );
}

function destructureSource(
  init: TSESTree.Expression,
  imports: ReadonlyMap<string, ImportBinding>,
): string | null {
  const direct = firstPartyRef(init, imports);
  if (direct !== null) return direct.source;
  if (init.type !== T.ObjectExpression || init.properties.length === 0)
    return null;
  let first: string | null = null;
  for (const prop of init.properties) {
    if (prop.type !== T.SpreadElement) return null;
    const ref = firstPartyRef(prop.argument, imports);
    if (ref === null) return null;
    first ??= ref.source;
  }
  return first;
}

function checkPassThrough(
  state: RuleState,
  reportNode: TSESTree.Node,
  fn:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
): void {
  if (fn.generator) return;
  const call = singleCall(fn.body);
  if (
    call === null ||
    call.optional ||
    (call.typeArguments?.params.length ?? 0) > 0
  )
    return;
  const ref = firstPartyRef(call.callee, state.imports);
  if (ref !== null && forwardsParams(fn.params, call.arguments))
    state.report(reportNode, "passThroughWrapper", { callee: ref.callee });
}

function checkIdentityCall(
  state: RuleState,
  decl: TSESTree.VariableDeclarator,
  expr: TSESTree.Expression,
): boolean {
  if (
    expr.type !== T.CallExpression ||
    expr.optional ||
    (expr.typeArguments?.params.length ?? 0) > 0 ||
    expr.arguments.length !== 1 ||
    expr.callee.type !== T.Identifier ||
    !state.identityFunctions.has(expr.callee.name)
  ) {
    return false;
  }
  const arg = expr.arguments[0];
  if (arg === undefined || arg.type === T.SpreadElement) return false;
  const ref = firstPartyRef(arg, state.imports);
  if (ref === null) return false;
  state.reportAlias(
    decl,
    "aliasIdentityCall",
    decl.id.type === T.Identifier ? decl.id.name : ref.callee,
    ref.source,
  );
  return true;
}

function checkDeclarator(
  state: RuleState,
  decl: TSESTree.VariableDeclarator,
): void {
  if (decl.init === null) return;
  if (decl.init.type === T.Identifier && state.imports.has(decl.init.name)) {
    state.report(decl, "noReExportImported");
    return;
  }
  if (!state.detectAliases) return;
  if (decl.id.type === T.ObjectPattern) {
    const src = destructureSource(decl.init, state.imports);
    if (src !== null) {
      const guidance = state.isEntryPoint
        ? `Write explicit \`export { ... } from "${src}"\` statements.`
        : `Delete this alias and import directly from "${src}" where used.`;
      state.report(decl, "aliasDestructure", {
        count: String(countBindings(decl.id)),
        source: src,
        guidance,
      });
    }
    return;
  }
  const expr = unwrap(decl.init);
  const ns = getNsMember(expr, state.imports);
  if (ns !== null) {
    const name = decl.id.type === T.Identifier ? decl.id.name : ns.memberName;
    state.reportAlias(decl, "aliasNamespaceMember", name, ns.binding.source);
    return;
  }
  if (checkIdentityCall(state, decl, expr)) return;
  if (
    expr.type === T.ArrowFunctionExpression ||
    expr.type === T.FunctionExpression
  )
    checkPassThrough(state, decl, expr);
}

function checkClass(state: RuleState, decl: TSESTree.ClassDeclaration): void {
  if (
    !state.detectAliases ||
    decl.superClass === null ||
    decl.body.body.length > 0 ||
    decl.implements.length > 0 ||
    decl.decorators.length > 0 ||
    (decl.superTypeArguments?.params.length ?? 0) > 0
  ) {
    return;
  }
  const ref = firstPartyRef(decl.superClass, state.imports);
  if (ref !== null)
    state.report(decl, "aliasEmptySubclass", {
      name: decl.id?.name ?? ref.callee,
      source: ref.source,
    });
}

function checkDeclaration(
  state: RuleState,
  decl: TSESTree.NamedExportDeclarations,
): void {
  if (decl.type === T.VariableDeclaration) {
    for (const d of decl.declarations) checkDeclarator(state, d);
  } else if (decl.type === T.TSTypeAliasDeclaration) {
    checkTypeAlias(state, decl);
  } else if (decl.type === T.ClassDeclaration) {
    checkClass(state, decl);
  } else if (state.detectAliases && decl.type === T.FunctionDeclaration) {
    checkPassThrough(state, decl, decl);
  }
}

export function checkExportNamedDeclaration(
  state: RuleState,
  node: TSESTree.ExportNamedDeclaration,
): void {
  if (node.source !== null) {
    if (!state.isEntryPoint) state.report(node, "noExportNamed");
    return;
  }
  if (node.declaration !== null) {
    checkDeclaration(state, node.declaration);
    return;
  }
  if (state.isEntryPoint) return;
  for (const spec of node.specifiers) {
    if (
      state.imports.has(spec.local.name) &&
      !state.localDeclarations.has(spec.local.name)
    ) {
      state.report(spec, "noReExportImported");
    }
  }
}
