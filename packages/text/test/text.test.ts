import { describe, expect, test } from "vitest";
import {
  chunkGraphemes,
  escapeHtml,
  firstGraphemes,
  graphemePrefix,
  slugify,
  truncate,
  truncateGraphemes,
} from "@shepherdjerred/text";

describe("truncate", () => {
  test("returns fitting text unchanged", () => {
    expect(truncate("hello", 5)).toBe("hello");
    expect(truncate("", 0)).toBe("");
    expect(graphemePrefix("hello", 5)).toBe("hello");
    expect(graphemePrefix("hello", 3)).toBe("hel");
  });

  test("truncates with default ellipsis inside budget", () => {
    expect(truncate("hello world", 6)).toBe("hello…");
    expect(truncate("a😀b😀c", 4)).toBe("a😀…");
    expect(truncateGraphemes("hello", 3, "...")).toBe("...");
  });

  test("supports custom indicator and rejects invalid budgets with descriptive messages", () => {
    expect(truncate("abcdefghij", 6, "...")).toBe("abc...");
    expect(() => truncate("abcdef", 2, "...")).toThrow(
      "indicator (3 units) exceeds maxLength 2",
    );
    expect(() => truncate("abc", -1)).toThrow(
      "maxLength must be a non-negative integer, got -1",
    );
    expect(() => graphemePrefix("abc", -1)).toThrow(
      "maxLength must be a non-negative integer, got -1",
    );
    expect(() => firstGraphemes("abc", -1)).toThrow(
      "count must be a non-negative integer, got -1",
    );
  });
});

describe("chunkGraphemes", () => {
  test("handles empty text, exact budget, and invalid budgets", () => {
    expect(chunkGraphemes("", 5)).toEqual([]);
    expect(chunkGraphemes("hello", 5)).toEqual(["hello"]);
    expect(chunkGraphemes("abc", 1)).toEqual(["a", "b", "c"]);
    expect(() => chunkGraphemes("abc", 0)).toThrow(
      "maxLength must be positive to chunk text",
    );
    expect(() => chunkGraphemes("abc", -1)).toThrow(
      "maxLength must be a non-negative integer, got -1",
    );
    expect(() => chunkGraphemes("😀", 1)).toThrow(
      "maxLength 1 cannot hold a code point outside the Basic Multilingual Plane",
    );
  });

  test("splits oversized combining clusters between code points and preserves full text", () => {
    const cluster = "e\u{0301}\u{0302}\u{0303}";
    const chunks = chunkGraphemes(`a${cluster}b`, 2);
    expect(chunks.every((chunk) => chunk.length <= 2)).toBe(true);
    expect(chunks.join("")).toBe(`a${cluster}b`);
    expect(chunkGraphemes("ab", 1)).toEqual(["a", "b"]);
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
    expect(slugify("---hello---")).toBe("hello");
    expect(slugify("hello-world-example", { maxLength: 6 })).toBe("hello");
    expect(slugify("hello-world", { maxLength: 5 })).toBe("hello");
    expect(slugify("hello", { maxLength: 5 })).toBe("hello");
    expect(slugify("hello---world", { maxLength: 6 })).toBe("hello");
    expect(slugify("ab-cd", { maxLength: 3 })).toBe("ab");
    expect(slugify("hello", { maxLength: 0, fallback: "fallback" })).toBe(
      "fallback",
    );
  });

  test("rejects negative or non-integer maxLength", () => {
    expect(() => slugify("hello", { maxLength: -1 })).toThrow(RangeError);
    expect(() => slugify("hello", { maxLength: 2.5 })).toThrow(RangeError);
  });
});
