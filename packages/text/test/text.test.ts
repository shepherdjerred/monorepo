import { describe, expect, test } from "vitest";
import { escapeHtml, slugify, truncate } from "@shepherdjerred/text";

describe("truncate", () => {
  test("returns fitting text unchanged", () => {
    expect(truncate("hello", 5)).toBe("hello");
    expect(truncate("", 0)).toBe("");
  });

  test("truncates with default ellipsis inside budget", () => {
    expect(truncate("hello world", 6)).toBe("hello…");
    expect(truncate("a😀b😀c", 4)).toBe("a😀…");
  });

  test("supports custom indicator and rejects invalid budgets", () => {
    expect(truncate("abcdefghij", 6, "...")).toBe("abc...");
    expect(() => truncate("abcdef", 2, "...")).toThrow(RangeError);
    expect(() => truncate("abc", -1)).toThrow(RangeError);
  });
});

describe("escapeHtml", () => {
  test("escapes all five HTML metacharacters", () => {
    expect(escapeHtml(`<a href="x" title='y'>A & B</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;A &amp; B&lt;/a&gt;",
    );
  });

  test("leaves plain text and empty strings unchanged", () => {
    expect(escapeHtml("")).toBe("");
    expect(escapeHtml("Hello world 123")).toBe("Hello world 123");
  });

  test("does not double-decode existing entities", () => {
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
  });
});

describe("slugify", () => {
  test("normalizes free text into lowercase ASCII kebab-case", () => {
    expect(slugify("  Hello, World!  ")).toBe("hello-world");
    expect(slugify("PR #123: Fix_all---things")).toBe("pr-123-fix-all-things");
    expect(slugify("Café Crème naïve")).toBe("cafe-creme-naive");
  });

  test("returns empty string or fallback when nothing remains", () => {
    expect(slugify("   !!!   ")).toBe("");
    expect(slugify("   !!!   ", { fallback: "item" })).toBe("item");
    expect(slugify("", { fallback: "chat" })).toBe("chat");
  });

  test("enforces maxLength and trims trailing hyphens", () => {
    expect(slugify("hello-world-example", { maxLength: 6 })).toBe("hello");
    expect(slugify("hello-world", { maxLength: 5 })).toBe("hello");
    expect(slugify("hello---world", { maxLength: 6 })).toBe("hello");
    expect(slugify("hello", { maxLength: 0, fallback: "fallback" })).toBe(
      "fallback",
    );
  });

  test("rejects negative or non-integer maxLength", () => {
    expect(() => slugify("hello", { maxLength: -1 })).toThrow(RangeError);
    expect(() => slugify("hello", { maxLength: 2.5 })).toThrow(RangeError);
  });
});
