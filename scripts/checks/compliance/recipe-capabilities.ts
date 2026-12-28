import ts from "typescript";

type Sources = {
  readonly contract: string;
  readonly steps?: string;
  readonly target?: string;
};

function unsupported(detail: string): never {
  throw new Error(
    `Cannot read Delivery recipe capabilities: ${detail}. Update the compatibility check for the reader's schema.`,
  );
}

function parse(file: string, source: string | undefined) {
  if (source === undefined) unsupported(`missing ${file}`);
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
}

function schema(file: ts.SourceFile, name: string): ts.Expression {
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if (
      statement.modifiers?.some(
        (m) => m.kind === ts.SyntaxKind.ExportKeyword,
      ) !== true
    )
      continue;
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText() === name && declaration.initializer)
        return declaration.initializer;
    }
  }
  unsupported(`missing ${name} in ${file.fileName}`);
}

function imports(file: ts.SourceFile, from: string, name: string): boolean {
  return file.statements.some((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.importClause?.phaseModifier !== undefined ||
      statement.moduleSpecifier.text !== from
    )
      return false;
    const bindings = statement.importClause?.namedBindings;
    return (
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some(
        (item) =>
          !item.isTypeOnly &&
          item.name.text === name &&
          item.propertyName === undefined,
      )
    );
  });
}

function args(node: ts.Expression, method: string, count = 1) {
  if (
    !ts.isCallExpression(node) ||
    node.expression.getText() !== `z.${method}` ||
    node.arguments.length !== count
  )
    unsupported(`expected z.${method} in ${node.getSourceFile().fileName}`);
  return node.arguments;
}

function array(node: ts.Expression | undefined) {
  if (!node || !ts.isArrayLiteralExpression(node) || node.elements.length === 0)
    unsupported("expected a nonempty literal array of formats or steps");
  return node.elements;
}

function literal(node: ts.Expression | undefined) {
  if (!node || !ts.isStringLiteral(node) || node.text === "")
    unsupported("expected a string literal for a recipe format or step kind");
  return node.text;
}

function stepKind(step: ts.Expression): string {
  const [shape] = args(step, "strictObject");
  if (!shape || !ts.isObjectLiteralExpression(shape))
    unsupported("expected a literal Kubernetes step shape");
  let kind: string | undefined;
  for (const field of shape.properties) {
    if (
      ts.isSpreadAssignment(field) &&
      field.expression.getText() === "stepFields"
    )
      continue;
    if (!ts.isPropertyAssignment(field) || !ts.isIdentifier(field.name))
      unsupported("unrecognized Kubernetes step property");
    if (field.name.text !== "kind") continue;
    if (kind !== undefined) unsupported("duplicate Kubernetes step kind");
    kind = literal(args(field.initializer, "literal")[0]);
  }
  return kind ?? unsupported("missing Kubernetes step kind");
}

/** Inspect only the two exported reader schemas. Never import or run base code. */
export function recipeCapabilities(sources: Sources): {
  stepKinds: ReadonlySet<string>;
  artifactFormats: ReadonlySet<string>;
} {
  const contract = parse("recipe-contract.ts", sources.contract);
  const formats = schema(contract, "ArtifactParameterFormatSchema");
  // The step union originally lived in the contract itself.
  const steps = imports(contract, "./recipe-steps.ts", "KubernetesStepSchema")
    ? parse("recipe-steps.ts", sources.steps)
    : contract;
  const [key, members] = args(
    schema(steps, "KubernetesStepSchema"),
    "discriminatedUnion",
    2,
  );
  if (literal(key) !== "kind") unsupported("expected the kind discriminator");
  const stepKinds = array(members).map((member) => {
    if (
      ts.isIdentifier(member) &&
      member.text === "StreamIdleStepSchema" &&
      imports(steps, "./recipe-target.ts", member.text)
    ) {
      return stepKind(
        schema(parse("recipe-target.ts", sources.target), member.text),
      );
    }
    return stepKind(member);
  });
  return {
    stepKinds: new Set(stepKinds),
    artifactFormats: new Set(
      array(args(formats, "enum")[0]).map((node) => literal(node)),
    ),
  };
}
