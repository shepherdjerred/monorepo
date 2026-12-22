import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";

const FORM_CONTROL_TAGS = new Set([
  "input",
  "select",
  "textarea",
  "Input",
  "Textarea",
  "Combobox",
  "ChampionCombobox",
  "RiotIdCombobox",
  "DiscordMemberCombobox",
  "PlayerAliasCombobox",
  "TimezoneSelect",
]);

const LABEL_CHECKED_TAGS = new Set([
  "input",
  "select",
  "textarea",
  "Input",
  "Textarea",
]);

const LABEL_WRAPPER_TAGS = new Set(["label", "Label", "LabeledControl"]);

const FORWARDED_PROP_SPREAD_PATTERN = /^(?:props|field|rest|\w*Props)$/;

type ControlViolation = {
  file: string;
  line: number;
  tag: string;
  reason: string;
};

type ControlFindings = {
  missingNames: ControlViolation[];
  missingLabels: ControlViolation[];
};

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

function getStringLiteralValue(
  initializer: ts.JsxAttributeValue | undefined,
): string | null {
  if (initializer === undefined) return null;
  if (ts.isStringLiteral(initializer)) return initializer.text;
  if (ts.isJsxExpression(initializer) && initializer.expression !== undefined) {
    const unwrapped = unwrapExpression(initializer.expression);
    if (
      ts.isStringLiteral(unwrapped) ||
      ts.isNoSubstitutionTemplateLiteral(unwrapped)
    ) {
      return unwrapped.text;
    }
  }
  return null;
}

function isAriaHiddenTrue(
  initializer: ts.JsxAttributeValue | undefined,
): boolean {
  if (initializer === undefined) return true;
  if (ts.isStringLiteral(initializer)) return initializer.text === "true";
  if (ts.isJsxExpression(initializer) && initializer.expression !== undefined) {
    const unwrapped = unwrapExpression(initializer.expression);
    return (
      unwrapped.kind === ts.SyntaxKind.TrueKeyword ||
      (ts.isStringLiteral(unwrapped) && unwrapped.text === "true")
    );
  }
  return false;
}

function hasNonEmptyNameAttribute(
  initializer: ts.JsxAttributeValue | undefined,
): boolean {
  if (initializer === undefined) return false;
  if (ts.isStringLiteral(initializer)) {
    return initializer.text.trim().length > 0;
  }
  if (
    !ts.isJsxExpression(initializer) ||
    initializer.expression === undefined
  ) {
    return false;
  }
  const unwrapped = unwrapExpression(initializer.expression);
  if (
    ts.isStringLiteral(unwrapped) ||
    ts.isNoSubstitutionTemplateLiteral(unwrapped)
  ) {
    return unwrapped.text.trim().length > 0;
  }
  if (
    unwrapped.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(unwrapped) && unwrapped.text === "undefined")
  ) {
    return false;
  }
  return true;
}

function objectLiteralHasName(
  literal: ts.ObjectLiteralExpression,
  sourceFile: ts.SourceFile,
): boolean {
  return literal.properties.some((property) => {
    if (ts.isShorthandPropertyAssignment(property)) {
      return property.name.text === "name";
    }
    if (!ts.isPropertyAssignment(property)) return false;
    const propName = property.name
      .getText(sourceFile)
      .replaceAll(/^["']|["']$/gu, "");
    if (propName !== "name") return false;
    const value = unwrapExpression(property.initializer);
    if (
      ts.isStringLiteral(value) ||
      ts.isNoSubstitutionTemplateLiteral(value)
    ) {
      return value.text.trim().length > 0;
    }
    return true;
  });
}

function spreadSuppliesName(
  expression: ts.Expression,
  sourceFile: ts.SourceFile,
): boolean {
  const unwrapped = unwrapExpression(expression);
  if (ts.isIdentifier(unwrapped)) {
    return FORWARDED_PROP_SPREAD_PATTERN.test(unwrapped.text);
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    return FORWARDED_PROP_SPREAD_PATTERN.test(unwrapped.name.text);
  }
  if (ts.isObjectLiteralExpression(unwrapped)) {
    return objectLiteralHasName(unwrapped, sourceFile);
  }
  if (ts.isCallExpression(unwrapped)) {
    return unwrapped.arguments.some((arg) => {
      const unwrappedArg = unwrapExpression(arg);
      return (
        ts.isObjectLiteralExpression(unwrappedArg) &&
        objectLiteralHasName(unwrappedArg, sourceFile)
      );
    });
  }
  return false;
}

function collectHtmlForValues(sourceFile: ts.SourceFile): Set<string> {
  const htmlForValues = new Set<string>();
  function visit(node: ts.Node): void {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sourceFile);
      if (tag === "label" || tag === "Label") {
        for (const prop of node.attributes.properties) {
          if (
            ts.isJsxAttribute(prop) &&
            prop.name.getText(sourceFile) === "htmlFor" &&
            prop.initializer !== undefined
          ) {
            htmlForValues.add(prop.initializer.getText(sourceFile));
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return htmlForValues;
}

function extractAttributes(
  node: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  sourceFile: ts.SourceFile,
): { attributes: Map<string, ts.JsxAttribute>; spreads: ts.Expression[] } {
  const attributes = new Map<string, ts.JsxAttribute>();
  const spreads: ts.Expression[] = [];
  for (const prop of node.attributes.properties) {
    if (ts.isJsxAttribute(prop)) {
      attributes.set(prop.name.getText(sourceFile), prop);
    } else if (ts.isJsxSpreadAttribute(prop)) {
      spreads.push(prop.expression);
    }
  }
  return { attributes, spreads };
}

function isHiddenControl(attributes: Map<string, ts.JsxAttribute>): boolean {
  const typeAttr = attributes.get("type");
  if (getStringLiteralValue(typeAttr?.initializer) === "hidden") return true;
  const ariaHiddenAttr = attributes.get("aria-hidden");
  return (
    ariaHiddenAttr !== undefined && isAriaHiddenTrue(ariaHiddenAttr.initializer)
  );
}

function inspectControlElement(params: {
  node: ts.JsxOpeningElement | ts.JsxSelfClosingElement;
  sourceFile: ts.SourceFile;
  filePath: string;
  inLabel: boolean;
  htmlForValues: ReadonlySet<string>;
  findings: ControlFindings;
}): void {
  const { node, sourceFile, filePath, inLabel, htmlForValues, findings } =
    params;
  const tag = node.tagName.getText(sourceFile);
  if (!FORM_CONTROL_TAGS.has(tag)) return;

  const { attributes, spreads } = extractAttributes(node, sourceFile);
  if (isHiddenControl(attributes)) return;

  const { line } = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile),
  );
  const nameAttr = attributes.get("name");
  const hasValidName =
    (nameAttr !== undefined &&
      hasNonEmptyNameAttribute(nameAttr.initializer)) ||
    spreads.some((expr) => spreadSuppliesName(expr, sourceFile));

  if (!hasValidName) {
    findings.missingNames.push({
      file: filePath,
      line: line + 1,
      tag,
      reason: "missing non-empty name attribute",
    });
  }

  if (!LABEL_CHECKED_TAGS.has(tag)) return;
  const idText = attributes.get("id")?.initializer?.getText(sourceFile);
  const hasLabel =
    inLabel ||
    attributes.has("aria-label") ||
    attributes.has("aria-labelledby") ||
    (idText !== undefined && htmlForValues.has(idText));

  if (!hasLabel) {
    findings.missingLabels.push({
      file: filePath,
      line: line + 1,
      tag,
      reason:
        "missing accessible label (wrapping label, htmlFor, aria-label, or aria-labelledby)",
    });
  }
}

function inspectFormControlsInSource(
  sourceText: string,
  filePath: string,
): ControlFindings {
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const htmlForValues = collectHtmlForValues(sourceFile);
  const findings: ControlFindings = { missingNames: [], missingLabels: [] };

  function visit(node: ts.Node, inLabel: boolean): void {
    const nextInLabel =
      inLabel ||
      (ts.isJsxElement(node) &&
        LABEL_WRAPPER_TAGS.has(
          node.openingElement.tagName.getText(sourceFile),
        ));

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      inspectControlElement({
        node,
        sourceFile,
        filePath,
        inLabel,
        htmlForValues,
        findings,
      });
    }

    ts.forEachChild(node, (child) => {
      visit(child, nextInLabel);
    });
  }

  visit(sourceFile, false);
  return findings;
}

async function collectAppTsxFiles(srcRoot: string): Promise<string[]> {
  const glob = new Bun.Glob("**/*.tsx");
  const results: string[] = [];
  for await (const relativePath of glob.scan({ cwd: srcRoot })) {
    if (
      !relativePath.includes(".test.") &&
      !relativePath.includes(".stories.")
    ) {
      results.push(relativePath);
    }
  }
  results.sort();
  return results;
}

describe("semantic form control names and labels", () => {
  test("every visible form control in app/src exposes a stable name and accessible label", async () => {
    const srcRoot = path.dirname(fileURLToPath(import.meta.url));
    const files = await collectAppTsxFiles(srcRoot);
    expect(files.length).toBeGreaterThan(0);

    const missingNames: ControlViolation[] = [];
    const missingLabels: ControlViolation[] = [];

    for (const relativePath of files) {
      const sourceText = await Bun.file(
        path.join(srcRoot, relativePath),
      ).text();
      const findings = inspectFormControlsInSource(sourceText, relativePath);
      missingNames.push(...findings.missingNames);
      missingLabels.push(...findings.missingLabels);
    }

    expect(
      missingNames,
      "all visible form controls in app/src must declare a non-empty name attribute",
    ).toEqual([]);
    expect(
      missingLabels,
      "all visible form controls in app/src must expose an accessible label",
    ).toEqual([]);
  });

  test("static guard detects unnamed controls and allows hidden or forwarded controls", () => {
    const sample = `
      function Example(props: { field: Record<string, unknown>; error?: string }) {
        return (
          <form>
            <input type="hidden" value="csrf" />
            <input type="file" aria-hidden="true" />
            <input id="spread-ok" {...props.field} aria-label="Forwarded" />
            <label htmlFor="unnamed-checkbox">Include all</label>
            <input id="unnamed-checkbox" type="checkbox" />
            <Input
              aria-label="Empty name"
              name=""
              {...(props.error === undefined ? {} : { "aria-invalid": true })}
            />
          </form>
        );
      }
    `;

    const findings = inspectFormControlsInSource(sample, "fixture.tsx");
    expect(findings.missingNames).toEqual([
      {
        file: "fixture.tsx",
        line: 9,
        tag: "input",
        reason: "missing non-empty name attribute",
      },
      {
        file: "fixture.tsx",
        line: 10,
        tag: "Input",
        reason: "missing non-empty name attribute",
      },
    ]);
    expect(findings.missingLabels).toEqual([]);
  });
});
