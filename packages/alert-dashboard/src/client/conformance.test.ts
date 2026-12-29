import { readFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { createClientRegistry } from "./modules.ts";
import { expect, test } from "vitest";
import { conformanceProblems } from "@shepherdjerred/console-ui/testing";
import allowlist from "./conformance-allowlist.json" with { type: "json" };

// console-ui's per-app scan; Hub has burned conformance debt down to zero.
test("follows the console-ui vocabulary with zero allowlist entries", async () => {
  expect(allowlist).toEqual([]);
  expect(
    await conformanceProblems(import.meta.dirname, {
      also: ["../styles", "../modules"],
      requirePlatformShell: true,
    }),
  ).toEqual([]);
});

// Only unscoped, literal page.getByRole("link", { name }).click() calls.
// A link inside page content can legitimately have a secondary page's name.
function clickedLink(node: ts.Node) {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== "click"
  )
    return;
  const locator = node.expression.expression;
  if (
    !ts.isCallExpression(locator) ||
    !ts.isPropertyAccessExpression(locator.expression) ||
    locator.expression.name.text !== "getByRole" ||
    !ts.isIdentifier(locator.expression.expression) ||
    locator.expression.expression.text !== "page"
  )
    return;
  const [role, options] = locator.arguments;
  if (
    !role ||
    !options ||
    !ts.isStringLiteralLike(role) ||
    role.text !== "link" ||
    !ts.isObjectLiteralExpression(options) ||
    options.properties.some(ts.isSpreadAssignment)
  )
    return;
  const prop = options.properties.find(
    (item) =>
      ts.isPropertyAssignment(item) &&
      ts.isIdentifier(item.name) &&
      item.name.text === "name",
  );
  return prop &&
    ts.isPropertyAssignment(prop) &&
    ts.isStringLiteralLike(prop.initializer)
    ? prop.initializer.text
    : undefined;
}

function pageLinkClicks(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const links: { name: string; line: number }[] = [];
  function visit(node: ts.Node): void {
    const name = clickedLink(node);
    if (name !== undefined) {
      const { line } = source.getLineAndCharacterOfPosition(
        node.getStart(source),
      );
      links.push({ name, line: line + 1 });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return links;
}

test("the sidebar check inspects only direct literal page link clicks", () => {
  const text = [
    'await page.getByRole("link", { name: "Visible" }).click();',
    'await page.getByRole("main").getByRole("link", { name: "Details" }).click();',
    'await page.getByRole("option", { name: "Command" }).click();',
    'await page.getByRole("link", { name: computed }).click();',
    'await page.getByRole("link", { name: /pattern/ }).click();',
    'await page.getByRole("link", { name: "Label", ...settings }).click();',
    'await expect(page.getByRole("link", { name: "Gone" })).toHaveCount(0);',
    '// page.getByRole("link", { name: "Comment" }).click();',
  ].join("\n");
  expect(pageLinkClicks("example.spec.ts", text)).toEqual([
    { name: "Visible", line: 1 },
  ]);
});

test("Playwright navigation does not click palette-only pages as sidebar links", async () => {
  // Match the e2e server, where the Experiments upstream is disabled.
  const { nav, navGroups } = createClientRegistry(false);
  const visible = new Set(
    navGroups.flatMap((group) => group.items.map((item) => item.label)),
  );
  const hidden = new Set(
    nav.map((item) => item.label).filter((label) => !visible.has(label)),
  );
  const root = path.join(import.meta.dirname, "../../e2e");
  const problems: string[] = [];
  const files = [...new Bun.Glob("**/*.spec.ts").scanSync(root)];
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const text = await readFile(path.join(root, file), "utf8");
    for (const { name, line } of pageLinkClicks(file, text)) {
      if (hidden.has(name)) {
        problems.push(
          `e2e/${file}:${String(line)}: ${name} is hidden from the sidebar. Use Search and commands or scope a content link to its container.`,
        );
      }
    }
  }
  expect(problems).toEqual([]);
});
