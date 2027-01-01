import { describe, expect, test } from "vitest";

import {
  type AllowedCopies,
  evaluate,
  findOccurrences,
  formatList,
  isScanned,
  parseList,
  shrinkList,
} from "./evaluate.ts";
import { RULES } from "./rules.ts";

const EXAMPLE = "packages/example/src/example.ts";
const REASON = "Predates the check; move it to the owner.";

function linesOf(rule: string, path: string, text: string): readonly number[] {
  return (
    findOccurrences(RULES, { path, text }).find((entry) => entry.rule === rule)
      ?.lines ?? []
  );
}

describe("constant-time-compare", () => {
  test.each([
    [
      "a call that checks length first",
      `import { timingSafeEqual } from "node:crypto";
export const same = (a: Buffer, b: Buffer) =>
  a.length === b.length && timingSafeEqual(a, b);`,
      [3],
    ],
    ["a member call", `crypto.timingSafeEqual(a, b);`, [1]],
    [
      "a renamed import",
      `import { timingSafeEqual as same } from "node:crypto";
same(a, b);`,
      [2],
    ],
    [
      "a hand-rolled XOR loop",
      `let difference = left.length ^ right.length;
for (let i = 0; i < left.length; i += 1)
  difference |=
    (left.codePointAt(i) ?? 0) ^ (right.codePointAt(i) ?? 0);`,
      [3],
    ],
    [
      "an XOR fold",
      `left.reduce((sum, byte, i) => sum | (byte ^ right[i]), 0);`,
      [1],
    ],
    ["two calls", `timingSafeEqual(a, b);\ntimingSafeEqual(c, d);`, [1, 2]],
  ])("finds %s", (_name, text, expected) => {
    expect(linesOf("constant-time-compare", EXAMPLE, text)).toEqual(expected);
  });

  test.each([
    ["an import alone", `import { timingSafeEqual } from "node:crypto";`],
    ["prose", `// timingSafeEqual(a, b)\nconst name = "timingSafeEqual(";`],
    ["a hash", `hash = Math.imul(hash ^ code, 16_777_619) >>> 0;`],
    ["a random generator", `t ^= t + Math.imul(t ^ (t >>> 7), t | 61);`],
  ])("ignores %s", (_name, text) => {
    expect(linesOf("constant-time-compare", EXAMPLE, text)).toEqual([]);
  });

  test("lets the owner compare", () => {
    const text = `timingSafeEqual(a, b);`;
    expect(
      linesOf(
        "constant-time-compare",
        "packages/console-server/src/identity.ts",
        text,
      ),
    ).toEqual([]);
    expect(
      linesOf(
        "constant-time-compare",
        "packages/console-server-two/src/a.ts",
        text,
      ),
    ).toEqual([1]);
  });
});

describe("canonical-json", () => {
  test.each([
    [
      "a recursive function, whatever it is called",
      `function tidy(value) {
  if (Array.isArray(value)) return value.map((item) => tidy(item));
  return Object.fromEntries(
    Object.entries(value).sort().map(([k, v]) => [k, tidy(v)]),
  );
}`,
      [1],
    ],
    [
      "an arrow function that sorts a filtered key list",
      `const ordered = (value) =>
  Object.keys(value).filter(Boolean).toSorted().map((k) => ordered(value[k]));`,
      [1],
    ],
    [
      "keys sorted through a variable",
      `function tidy(value) {
  const keys = Object.keys(value);
  keys.sort();
  return keys.map((key) => tidy(value[key]));
}`,
      [1],
    ],
    [
      "a method that passes itself on",
      `class Writer {
  write(value) {
    return Object.values(Object.keys(value).sort()).map(this.write);
  }
}`,
      [2],
    ],
    [
      "an inline JSON.stringify replacer",
      `JSON.stringify(value, (_key, item) =>
  Object.fromEntries(Object.entries(item).sort()));`,
      [1],
    ],
    [
      "a named JSON.stringify replacer",
      `const order = (_key, item) => Object.fromEntries(Object.entries(item).sort());
JSON.stringify(value, order);`,
      [1],
    ],
  ])("finds %s", (_name, text, expected) => {
    expect(linesOf("canonical-json", EXAMPLE, text)).toEqual(expected);
  });

  test.each([
    [
      "sorting one object's keys",
      `function names(value) { return Object.keys(value).sort(); }`,
    ],
    [
      "a recursive function that sorts an array",
      `function flat(items) {
  Object.keys(items);
  return items.sort().flatMap((item) => flat(item));
}`,
    ],
    [
      "a replacer that sorts nothing",
      `const order = Object.keys(value).sort();
JSON.stringify(value, (_key, item) => clean(item));`,
    ],
  ])("ignores %s", (_name, text) => {
    expect(linesOf("canonical-json", EXAMPLE, text)).toEqual([]);
  });
});

describe("console-raw-hono", () => {
  test.each([
    `const app = new Hono();`,
    `const app = new Hono<Env>();`,
    `const app = new OpenAPIHono();`,
    `import { Hono as App } from "hono"; const app = new App();`,
    `const app = new hono.Hono();`,
  ])("finds %s in a console", (text) => {
    expect(
      linesOf("console-raw-hono", "packages/tracker/src/server/app.ts", text),
    ).toEqual([1]);
  });

  test("ignores the type, and services that are not consoles", () => {
    expect(
      linesOf(
        "console-raw-hono",
        "packages/tracker/src/server/routes.ts",
        `import type { Hono } from "hono";
export function mount(app: Hono): void {}`,
      ),
    ).toEqual([]);
    expect(
      linesOf(
        "console-raw-hono",
        "packages/storm-brain/src/app.ts",
        `const app = new Hono();`,
      ),
    ).toEqual([]);
  });
});

describe("legacy-errors-dsn", () => {
  test.each([
    ["an index read", `const dsn = Bun.env["BUGSINK_DSN"];`],
    ["a property read", `report(config.BUGSINK_DSN);`],
    ["a getter call", `const dsn = env.get("BUGSINK_DSN").asString();`],
    ["a destructured binding", `const { BUGSINK_DSN: dsn } = Bun.env;`],
    ["a name in a list", `const names = ["ERRORS_DSN", "BUGSINK_DSN"];`],
    ["Hub's second DSN", `const dsn = env["TEMPORAL_BUGSINK_DSN"];`],
    ["a schema without the new name", `z.object({ BUGSINK_DSN: z.url() });`],
    ["an extended schema", `Base.extend({ "BUGSINK_DSN": z.url() });`],
    [
      "a schema with only the other project's new name",
      `z.object({ ERRORS_DSN: z.url(), TEMPORAL_BUGSINK_DSN: z.url() });`,
    ],
  ])("finds %s", (_name, text) => {
    expect(linesOf("legacy-errors-dsn", EXAMPLE, text)).toEqual([1]);
  });

  test.each([
    ["blanking the variable", `spawn({ env: { BUGSINK_DSN: "" } });`],
    [
      "a schema with both names",
      `z.object({ ERRORS_DSN: z.url(), BUGSINK_DSN: z.url() });`,
    ],
    ["prose", `// BUGSINK_DSN\nlog("BUGSINK_DSN is not set");`],
    ["the new name", `const dsn = Bun.env["ERRORS_DSN"];`],
  ])("ignores %s", (_name, text) => {
    expect(linesOf("legacy-errors-dsn", EXAMPLE, text)).toEqual([]);
  });

  test("lets the resolver read it and charts name it", () => {
    const text = `const dsn = env["BUGSINK_DSN"];`;
    for (const path of [
      "packages/errors-config/src/server.ts",
      "packages/homelab/src/cdk8s/src/resources/flags/index.ts",
    ]) {
      expect(linesOf("legacy-errors-dsn", path, text)).toEqual([]);
    }
  });
});

describe("html-escape", () => {
  test.each([
    [
      "a function named escapeHtml",
      `function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
}`,
      [1],
    ],
    [
      "an arrow function escaping HTML entities under another name",
      `const cleanAttr = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");`,
      [1],
    ],
  ])("finds %s", (_name, text, expected) => {
    expect(linesOf("html-escape", EXAMPLE, text)).toEqual(expected);
  });

  test.each([
    [
      "a wrapper delegating to @shepherdjerred/text",
      `import { escapeHtml } from "@shepherdjerred/text";
export function escapeHtmlTitle(value: string): string {
  return escapeHtml(value);
}`,
    ],
    [
      "an XML escaper using &apos;",
      `function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("'", "&apos;");
}`,
    ],
    [
      "an HTML unescaper",
      `function decodeEntities(value: string): string {
  return value.replaceAll("&amp;", "&").replaceAll("&lt;", "<");
}`,
    ],
  ])("ignores %s", (_name, text) => {
    expect(linesOf("html-escape", EXAMPLE, text)).toEqual([]);
  });

  test("allows @shepherdjerred/text to own it and rejects a new duplicate via evaluate", () => {
    const duplicate = `function escapeHtml(s: string) {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
}`;
    expect(
      linesOf("html-escape", "packages/text/src/index.ts", duplicate),
    ).toEqual([]);
    const found = findOccurrences(RULES, { path: EXAMPLE, text: duplicate });
    const violations = evaluate({ rules: RULES, found, allow: [], base: [] });
    expect(violations.join("\n")).toContain(
      `html-escape: ${EXAMPLE} has 1 occurrence(s) (line 1), 0 allowed.`,
    );
  });
});

describe("slugify", () => {
  test.each([
    [
      "a hand-rolled slugify function",
      `export function slugify(text: string): string {
  return text.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-");
}`,
      [1],
    ],
    [
      "a prefixed slugifyTitle arrow function",
      `const slugifyTitle = (s: string) => s.toLowerCase().replaceAll(" ", "-");`,
      [1],
    ],
  ])("finds %s", (_name, text, expected) => {
    expect(linesOf("slugify", EXAMPLE, text)).toEqual(expected);
  });

  test("ignores thin wrappers delegating to @shepherdjerred/text and allows owner", () => {
    const delegated = `import { slugify } from "@shepherdjerred/text";
export function slugifyTitle(title: string): string {
  return slugify(title, { maxLength: 48, fallback: "chat" });
}`;
    expect(linesOf("slugify", EXAMPLE, delegated)).toEqual([]);
    expect(
      linesOf(
        "slugify",
        "packages/text/src/index.ts",
        `export function slugify(v: string) { return v.toLowerCase(); }`,
      ),
    ).toEqual([]);
  });

  test("rejects a new duplicate slugify via evaluate", () => {
    const duplicate = `export function slugify(v: string) { return v.toLowerCase(); }`;
    const found = findOccurrences(RULES, { path: EXAMPLE, text: duplicate });
    const violations = evaluate({ rules: RULES, found, allow: [], base: [] });
    expect(violations.join("\n")).toContain(
      `slugify: ${EXAMPLE} has 1 occurrence(s) (line 1), 0 allowed.`,
    );
  });
});

describe("text-truncate", () => {
  test.each([
    [
      "a hand-rolled truncate function using slice",
      `function truncate(value: string, max: number): string {
  return value.length <= max ? value : \`\${value.slice(0, max - 1)}…\`;
}`,
      [1],
    ],
    [
      "a hand-rolled truncateText arrow using substring",
      `const truncateText = (s: string, max: number) =>
  s.length <= max ? s : s.substring(0, max);`,
      [1],
    ],
  ])("finds %s", (_name, text, expected) => {
    expect(linesOf("text-truncate", EXAMPLE, text)).toEqual(expected);
  });

  test.each([
    [
      "a wrapper delegating to @shepherdjerred/text",
      `import { truncate } from "@shepherdjerred/text";
export function truncateLabel(value: string, max: number): string {
  return truncate(value, max);
}`,
    ],
    [
      "a wrapper delegating to another local helper without raw slicing",
      `export function truncateState(value: string): string {
  return truncateForLog(value, 100);
}`,
    ],
  ])("ignores %s", (_name, text) => {
    expect(linesOf("text-truncate", EXAMPLE, text)).toEqual([]);
  });

  test("rejects a new duplicate truncate via evaluate", () => {
    const duplicate = `function truncate(s: string, n: number) { return s.slice(0, n); }`;
    const found = findOccurrences(RULES, { path: EXAMPLE, text: duplicate });
    const violations = evaluate({ rules: RULES, found, allow: [], base: [] });
    expect(violations.join("\n")).toContain(
      `text-truncate: ${EXAMPLE} has 1 occurrence(s) (line 1), 0 allowed.`,
    );
  });
});

describe("the files it reads", () => {
  test.each([
    "packages/example/src/a.ts",
    "packages/example/src/a.tsx",
    "ci/ci-image/a.mjs",
    "packages/example/dist/a.ts",
    "packages/example/src/generated/a.ts",
  ])("reads %s", (path) => {
    expect(isScanned(path)).toBe(true);
  });

  test.each([
    "packages/example/src/a.test.ts",
    "packages/example/src/a.d.ts",
    "packages/example/src/a.rs",
    "sandbox/poc/a.ts",
  ])("skips %s", (path) => {
    expect(isScanned(path)).toBe(false);
  });
});

describe("the list", () => {
  const rule = "constant-time-compare";
  const entry = (path: string, count = 1, reason = REASON): AllowedCopies => ({
    rule,
    path,
    count,
    reason,
  });
  const seen = (path: string, count = 1) => ({
    rule,
    path,
    lines: Array.from({ length: count }, (_, index) => index + 1),
  });
  const judge = (
    found: ReturnType<typeof seen>[],
    allow: AllowedCopies[],
    base?: AllowedCopies[],
  ) => evaluate({ rules: RULES, found, allow, base }).join("\n");

  test("accepts exactly the listed copies", () => {
    const allow = [entry("a.ts"), entry("b.ts", 2)];
    expect(judge([seen("a.ts"), seen("b.ts", 2)], allow, allow)).toBe("");
  });

  test("fails a copy in a file with no entry, and says what to do", () => {
    const message = judge([seen("new.ts")], []);
    expect(message).toContain(
      "constant-time-compare: new.ts has 1 occurrence(s) (line 1), 0 allowed.",
    );
    expect(message).toContain("@shepherdjerred/console-server");
    expect(message).toContain("config/single-owners.json");
  });

  test("fails one more copy in a listed file", () => {
    expect(judge([seen("a.ts", 2)], [entry("a.ts")])).toContain("1 allowed");
  });

  test("fails an entry whose copies are fewer or gone", () => {
    expect(judge([seen("a.ts")], [entry("a.ts", 2)])).toContain(
      "has 1 occurrence(s), 2 allowed. The list only shrinks",
    );
    expect(judge([], [entry("a.ts")])).toContain("has 0 occurrence(s)");
  });

  test("fails an unknown rule, a duplicate and a wrong order", () => {
    const found = [seen("a.ts"), seen("b.ts")];
    expect(
      judge(found, [{ ...entry("a.ts"), rule: "no-such-rule" }]),
    ).toContain('"no-such-rule" is not a rule');
    expect(
      judge(found, [entry("a.ts"), entry("a.ts"), entry("b.ts")]),
    ).toContain("a.ts is listed twice");
    expect(judge(found, [entry("b.ts"), entry("a.ts")])).toContain(
      "a.ts is out of order",
    );
  });

  test("a new or raised entry needs a reason of its own", () => {
    const base = [entry("a.ts")];
    const found = [seen("a.ts"), seen("b.ts")];
    expect(judge(found, [entry("a.ts"), entry("b.ts")], base)).toContain(
      "b.ts is new or allows more than before",
    );
    expect(judge([seen("a.ts", 2)], [entry("a.ts", 2)], base)).toContain(
      "a.ts is new or allows more than before",
    );
    const argued = entry("b.ts", 1, "Runs where no package can be imported.");
    expect(judge(found, [entry("a.ts"), argued], base)).toBe("");
  });

  test("--write lowers, drops and sorts, and never adds", () => {
    expect(
      shrinkList(
        [entry("c.ts", 3), entry("b.ts"), entry("a.ts")],
        [seen("a.ts", 2), seen("c.ts", 1), seen("new.ts")],
      ),
    ).toEqual([entry("a.ts"), entry("c.ts")]);
  });

  test("round-trips through its file format", () => {
    const allow = [entry("a.ts")];
    expect(parseList(formatList(allow))).toEqual(allow);
  });

  test.each([
    ["a zero count", { ...entry("a.ts"), count: 0 }],
    ["a short reason", { ...entry("a.ts"), reason: "needed" }],
    ["an unknown field", { ...entry("a.ts"), line: 3 }],
  ])("rejects %s", (_name, bad) => {
    expect(() =>
      parseList(JSON.stringify({ version: 1, allow: [bad] })),
    ).toThrow();
  });
});
