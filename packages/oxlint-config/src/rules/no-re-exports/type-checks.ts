import { AST_NODE_TYPES as T, type TSESTree } from "@typescript-eslint/utils";

type ImportBinding = {
  source: string;
  kind: "named" | "default" | "namespace";
  firstParty: boolean;
};

type TypeCheckState = {
  detectAliases: boolean;
  isFirstParty: (source: string) => boolean;
  imports: Map<string, ImportBinding>;
  nonExportedTypeAliases: Map<string, TSESTree.TSTypeAliasDeclaration>;
  report: (node: TSESTree.Node, messageId: "noReExportImported") => void;
  reportAlias: (
    node: TSESTree.Node,
    messageId: "aliasQualifiedType" | "aliasIdentityType",
    name: string,
    source: string,
  ) => void;
};

function isParamRef(
  node: TSESTree.TypeNode | null | undefined,
  param: string,
): boolean {
  return (
    node?.type === T.TSTypeReference &&
    node.typeName.type === T.Identifier &&
    node.typeName.name === param &&
    (node.typeArguments?.params.length ?? 0) === 0
  );
}

function isIdentityMappedType(
  node: TSESTree.TSMappedType,
  param: string,
): boolean {
  if (
    Boolean(node.readonly) ||
    Boolean(node.optional) ||
    node.nameType !== null
  )
    return false;
  return (
    node.constraint.type === T.TSTypeOperator &&
    node.constraint.operator === "keyof" &&
    isParamRef(node.constraint.typeAnnotation, param) &&
    node.typeAnnotation?.type === T.TSIndexedAccessType &&
    isParamRef(node.typeAnnotation.objectType, param) &&
    isParamRef(node.typeAnnotation.indexType, node.key.name)
  );
}

function firstParamType(
  fn: TSESTree.TypeNode | undefined,
): TSESTree.TypeNode | undefined {
  if (fn?.type !== T.TSFunctionType || fn.params.length !== 1) return undefined;
  const p0 = fn.params[0];
  return p0?.type === T.Identifier
    ? p0.typeAnnotation?.typeAnnotation
    : undefined;
}

function isIdentityParameters(
  node: TSESTree.TSIndexedAccessType,
  param: string,
  aliases: ReadonlyMap<string, TSESTree.TSTypeAliasDeclaration>,
  visited: Set<string>,
): boolean {
  if (
    node.indexType.type !== T.TSLiteralType ||
    node.indexType.literal.type !== T.Literal ||
    node.indexType.literal.value !== 0 ||
    node.objectType.type !== T.TSTypeReference ||
    node.objectType.typeName.type !== T.Identifier ||
    node.objectType.typeName.name !== "Parameters" ||
    node.objectType.typeArguments?.params.length !== 1
  ) {
    return false;
  }
  const p0Type = firstParamType(node.objectType.typeArguments.params[0]);
  return (
    p0Type !== undefined && isIdentityBody(p0Type, param, aliases, visited)
  );
}

function isIdentityReturn(
  arg: TSESTree.TypeNode,
  param: string,
  aliases: ReadonlyMap<string, TSESTree.TSTypeAliasDeclaration>,
  visited: Set<string>,
): boolean {
  const ret =
    arg.type === T.TSFunctionType && arg.params.length === 0
      ? arg.returnType?.typeAnnotation
      : undefined;
  return ret !== undefined && isIdentityBody(ret, param, aliases, visited);
}

function isIdentityRef(
  node: TSESTree.TSTypeReference,
  param: string,
  aliases: ReadonlyMap<string, TSESTree.TSTypeAliasDeclaration>,
  visited: Set<string>,
): boolean {
  if (
    node.typeName.type !== T.Identifier ||
    node.typeArguments?.params.length !== 1
  )
    return false;
  const arg = node.typeArguments.params[0];
  if (arg === undefined) return false;
  if (node.typeName.name === "ReturnType")
    return isIdentityReturn(arg, param, aliases, visited);
  const helper = aliases.get(node.typeName.name);
  const hParam =
    helper?.typeParameters?.params.length === 1
      ? helper.typeParameters.params[0]
      : undefined;
  if (
    !helper ||
    !hParam ||
    visited.has(node.typeName.name) ||
    !isIdentityBody(arg, param, aliases, visited)
  ) {
    return false;
  }
  visited.add(node.typeName.name);
  return isIdentityBody(
    helper.typeAnnotation,
    hParam.name.name,
    aliases,
    visited,
  );
}

function isIdentityBody(
  node: TSESTree.TypeNode,
  param: string,
  aliases: ReadonlyMap<string, TSESTree.TSTypeAliasDeclaration>,
  visited: Set<string>,
): boolean {
  if (isParamRef(node, param)) return true;
  if (node.type === T.TSMappedType) return isIdentityMappedType(node, param);
  if (node.type === T.TSConditionalType) {
    return (
      isParamRef(node.checkType, param) &&
      (node.extendsType.type === T.TSUnknownKeyword ||
        node.extendsType.type === T.TSAnyKeyword) &&
      node.falseType.type === T.TSNeverKeyword &&
      isIdentityBody(node.trueType, param, aliases, visited)
    );
  }
  if (node.type === T.TSIndexedAccessType)
    return isIdentityParameters(node, param, aliases, visited);
  if (node.type === T.TSTypeReference)
    return isIdentityRef(node, param, aliases, visited);
  return false;
}

function argsMatchOwnParams(
  typeArgs: TSESTree.TSTypeParameterInstantiation | null | undefined,
  typeParams: TSESTree.TSTypeParameterDeclaration | null | undefined,
): boolean {
  if (!typeArgs || typeArgs.params.length === 0) return true;
  const own = typeParams?.params ?? [];
  if (typeArgs.params.length !== own.length) return false;
  return typeArgs.params.every((arg, i) => {
    const exp = own[i];
    return exp !== undefined && isParamRef(arg, exp.name.name);
  });
}

function firstPartyTypeSource(
  node: TSESTree.TypeNode,
  imports: ReadonlyMap<string, ImportBinding>,
): string | null {
  const name =
    node.type === T.TSTypeReference
      ? node.typeName
      : node.type === T.TSTypeQuery
        ? node.exprName
        : null;
  if (name === null) return null;
  if (name.type === T.Identifier) {
    const b = imports.get(name.name);
    return b?.firstParty === true ? b.source : null;
  }
  if (name.type === T.TSQualifiedName && name.left.type === T.Identifier) {
    const b = imports.get(name.left.name);
    return b?.kind === "namespace" && b.firstParty ? b.source : null;
  }
  return null;
}

function checkIdentityAlias(
  state: TypeCheckState,
  decl: TSESTree.TSTypeAliasDeclaration,
  ann: TSESTree.TSTypeReference,
): void {
  if (
    ann.typeName.type !== T.Identifier ||
    ann.typeArguments?.params.length !== 1
  )
    return;
  const helper = state.nonExportedTypeAliases.get(ann.typeName.name);
  const typeArg = ann.typeArguments.params[0];
  const hParam =
    helper?.typeParameters?.params.length === 1
      ? helper.typeParameters.params[0]
      : undefined;
  if (!typeArg || !helper || !hParam) return;
  const source = firstPartyTypeSource(typeArg, state.imports);
  if (
    source !== null &&
    isIdentityBody(
      helper.typeAnnotation,
      hParam.name.name,
      state.nonExportedTypeAliases,
      new Set([ann.typeName.name]),
    )
  ) {
    state.reportAlias(decl, "aliasIdentityType", decl.id.name, source);
  }
}

export function checkTypeAlias(
  state: TypeCheckState,
  decl: TSESTree.TSTypeAliasDeclaration,
): void {
  const ann = decl.typeAnnotation;
  if (
    ann.type === T.TSTypeReference &&
    ann.typeName.type === T.Identifier &&
    state.imports.has(ann.typeName.name)
  ) {
    state.report(decl, "noReExportImported");
    return;
  }
  if (!state.detectAliases) return;
  if (ann.type === T.TSImportType) {
    const src = ann.source.value;
    if (
      state.isFirstParty(src) &&
      argsMatchOwnParams(ann.typeArguments, decl.typeParameters)
    ) {
      state.reportAlias(decl, "aliasQualifiedType", decl.id.name, src);
    }
    return;
  }
  if (ann.type !== T.TSTypeReference) return;
  if (
    ann.typeName.type === T.TSQualifiedName &&
    ann.typeName.left.type === T.Identifier
  ) {
    const b = state.imports.get(ann.typeName.left.name);
    if (
      b?.kind === "namespace" &&
      b.firstParty &&
      argsMatchOwnParams(ann.typeArguments, decl.typeParameters)
    ) {
      state.reportAlias(decl, "aliasQualifiedType", decl.id.name, b.source);
    }
    return;
  }
  checkIdentityAlias(state, decl, ann);
}
