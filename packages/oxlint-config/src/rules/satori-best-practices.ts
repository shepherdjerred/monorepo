import {
  AST_NODE_TYPES as T,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

type Options = [{ satoriPaths?: string[] }?];
type MessageIds =
  | "noClassNames"
  | "noImportedStyles"
  | "noDynamicJsx"
  | "noFontsInOptions"
  | "noExternalImages"
  | "noEventHandlers"
  | "noHtmlElements"
  | "elementWithoutDisplay";

const UNSUPPORTED_ELEMENTS = new Set(
  "input form textarea select option script style link meta base title noscript".split(
    " ",
  ),
);
const VALID_DISPLAYS = new Set(["flex", "contents", "none"]);

function getStyleDisplayValue(node: TSESTree.JSXElement): string | null {
  const styleAttr = node.openingElement.attributes.find(
    (attr) =>
      attr.type === T.JSXAttribute &&
      attr.name.type === T.JSXIdentifier &&
      attr.name.name === "style",
  );
  if (
    styleAttr?.type !== T.JSXAttribute ||
    styleAttr.value?.type !== T.JSXExpressionContainer ||
    styleAttr.value.expression.type !== T.ObjectExpression
  ) {
    return null;
  }
  const displayProp = styleAttr.value.expression.properties.find(
    (prop) =>
      prop.type === T.Property &&
      ((prop.key.type === T.Identifier && prop.key.name === "display") ||
        (prop.key.type === T.Literal && prop.key.value === "display")),
  );
  return displayProp?.type === T.Property &&
    displayProp.value.type === T.Literal
    ? String(displayProp.value.value)
    : null;
}

function countJSXElementChildren(node: TSESTree.JSXElement): number {
  let count = 0;
  for (const child of node.children) {
    if (child.type === T.JSXElement || child.type === T.JSXFragment) count++;
  }
  return count;
}

function isLikelyHookCall(node: TSESTree.CallExpression): boolean {
  if (node.callee.type === T.Identifier) {
    const { name } = node.callee;
    return (
      name.startsWith("use") &&
      (name.charAt(3).toUpperCase() === name.charAt(3) || name === "use")
    );
  }
  if (
    node.callee.type === T.MemberExpression &&
    node.callee.property.type === T.Identifier
  ) {
    const { name } = node.callee.property;
    return (
      name.startsWith("use") && name.charAt(3).toUpperCase() === name.charAt(3)
    );
  }
  return false;
}

export const satoriBestPractices = createRule<Options, MessageIds>({
  name: "satori-best-practices",
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce Satori best practices: inline styles, static JSX only, and proper font handling",
    },
    messages: {
      noClassNames:
        "Satori does not support CSS classes. Use inline styles instead. Components should use the 'style' prop with inline style objects.",
      noImportedStyles:
        "Satori does not support imported stylesheets or CSS modules. Use inline styles with the 'style' prop instead.",
      noDynamicJsx:
        "Satori components must be pure and stateless (no useState, useEffect, hooks). All JSX must be deterministic and static. Use data transformation outside the JSX if needed.",
      noFontsInOptions:
        "Fonts should be passed to satori() in the 'fonts' option as Buffers/ArrayBuffers with name, data, weight, and style. Do not rely on system fonts.",
      noExternalImages:
        "Avoid loading external images in Satori (requires extra I/O). Use base64-encoded image data URLs instead: src='data:image/png;base64,...' or pass images as Buffer.",
      noEventHandlers:
        "Satori components should not have event handlers (onClick, onChange, etc.). Satori renders to static SVG, not interactive components.",
      noHtmlElements:
        "Satori does not support this HTML element. Use supported elements: div, span, p, img, svg, button, etc. Avoid <input>, <form>, <script>, <style>, <link>.",
      elementWithoutDisplay:
        "Satori requires container elements with multiple children to have an explicit display property set to 'flex', 'contents', or 'none'. Add style={{display: 'flex'}} (or 'contents'/'none').",
    },
    schema: [
      {
        type: "object",
        properties: {
          satoriPaths: {
            type: "array",
            items: { type: "string" },
            description:
              "File paths that should be treated as Satori components",
          },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ satoriPaths: ["packages/report"] }],
  },
  create(context) {
    const satoriPaths = context.options[0]?.satoriPaths ?? ["packages/report"];
    const isSatori = (): boolean =>
      satoriPaths.some((p) => context.filename.includes(p));

    function checkAttrs(
      attrs: readonly (TSESTree.JSXAttribute | TSESTree.JSXSpreadAttribute)[],
      parentTag: string | null,
    ): void {
      for (const attr of attrs) {
        if (attr.type !== T.JSXAttribute || attr.name.type !== T.JSXIdentifier)
          continue;
        const { name } = attr.name;
        if (name === "className") {
          context.report({ node: attr, messageId: "noClassNames" });
        } else if (name.startsWith("on")) {
          context.report({ node: attr, messageId: "noEventHandlers" });
        } else if (
          name === "src" &&
          parentTag === "img" &&
          attr.value?.type === T.Literal &&
          /^(?:https?:)?\/\//u.test(String(attr.value.value))
        ) {
          context.report({ node: attr, messageId: "noExternalImages" });
        }
      }
    }

    function checkChildren(children: readonly TSESTree.JSXChild[]): void {
      for (const child of children) {
        if (
          (child.type === T.JSXExpressionContainer &&
            child.expression.type === T.CallExpression &&
            isLikelyHookCall(child.expression)) ||
          child.type === T.JSXSpreadChild
        ) {
          context.report({ node: child, messageId: "noDynamicJsx" });
        }
      }
    }

    return {
      JSXElement(node) {
        if (!isSatori()) return;
        const parentTag =
          node.openingElement.name.type === T.JSXIdentifier
            ? node.openingElement.name.name
            : null;
        if (parentTag !== null) {
          if (UNSUPPORTED_ELEMENTS.has(parentTag.toLowerCase())) {
            context.report({
              node: node.openingElement.name,
              messageId: "noHtmlElements",
            });
          }
          if (countJSXElementChildren(node) > 1) {
            const display = getStyleDisplayValue(node);
            if (display === null || !VALID_DISPLAYS.has(display)) {
              context.report({
                node: node.openingElement.name,
                messageId: "elementWithoutDisplay",
              });
            }
          }
        }
        checkAttrs(node.openingElement.attributes, parentTag);
        checkChildren(node.children);
      },
      ImportDeclaration(node) {
        if (
          node.source.value.endsWith(".css") ||
          node.source.value.endsWith(".scss") ||
          node.source.value.includes(".module.")
        ) {
          const text = context.sourceCode.getText();
          if (
            text.includes('import satori from "satori"') ||
            text.includes("from 'satori'")
          ) {
            context.report({ node, messageId: "noImportedStyles" });
          }
        }
      },
    };
  },
});
