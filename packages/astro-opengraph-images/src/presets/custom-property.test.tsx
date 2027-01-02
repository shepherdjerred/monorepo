import { JSDOM } from "jsdom";
import { isValidElement } from "react";
import { expect, test } from "vitest";
import { customProperty } from "./custom-property.tsx";

function extractDescription(node: unknown): string | undefined {
  if (typeof node === "string") {
    return node;
  }
  if (Array.isArray(node)) {
    let last: string | undefined;
    for (const child of node) {
      const text = extractDescription(child);
      if (text !== undefined) {
        last = text;
      }
    }
    return last;
  }
  if (isValidElement<{ children?: unknown }>(node)) {
    return extractDescription(node.props.children);
  }
  return undefined;
}

function descriptionFor(body: string): unknown {
  const { document } = new JSDOM(`<body>${body}</body>`).window;
  const rendered = customProperty({
    pathname: "/",
    dir: new URL("file:///dist/"),
    document,
    title: "Title",
    url: "https://example.com/",
    type: "website",
    image: "https://example.com/og.png",
  });
  return extractDescription(rendered);
}

test.each([
  { name: "short body", body: "hello", expected: "hello" },
  { name: "exactly 50", body: "a".repeat(50), expected: "a".repeat(50) },
  {
    name: "ASCII over 50",
    body: "a".repeat(60),
    expected: `${"a".repeat(50)}...`,
  },
  {
    name: "emoji straddling UTF-16 unit 50",
    body: `${"a".repeat(49)}😀${"b".repeat(5)}`,
    expected: `${"a".repeat(49)}😀...`,
  },
  {
    name: "ZWJ family emoji",
    body: "👨‍👩‍👧‍👦".repeat(60),
    expected: `${"👨‍👩‍👧‍👦".repeat(50)}...`,
  },
])("truncates the body by grapheme: $name", ({ body, expected }) => {
  const description = descriptionFor(body);
  expect(description).toBe(expected);
  expect(typeof description === "string" && description.isWellFormed()).toBe(
    true,
  );
});
