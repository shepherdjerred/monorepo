import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { runCliFileCheck } from "../lib/file-content-check.ts";
import {
  checkCssFiles,
  checkRepository,
  isCssLintCandidate,
  validateLessContent,
} from "./check-css-lint.ts";

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "css-lint-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("isCssLintCandidate", () => {
  test("selects .css, .scss, and .less files outside sandbox/ and vendor trees", () => {
    for (const candidate of [
      "packages/console-ui/src/styles/reset.css",
      "packages/sjer.red/src/styles/code.scss",
      "packages/storm-forum/styles/dark.less",
    ]) {
      expect(isCssLintCandidate(candidate)).toBe(true);
    }
  });

  test("excludes sandbox/, vendor trees, generated/, and non-CSS extensions", () => {
    for (const excluded of [
      "sandbox/scratch/broken.css",
      "packages/discord-video-stream/styles.css",
      "packages/dotfiles/dot_agents/skills/foo/style.css",
      "packages/app/generated/output.css",
      "packages/app/index.ts",
      "packages/app/README.md",
    ]) {
      expect(isCssLintCandidate(excluded)).toBe(false);
    }
  });
});

describe("validateLessContent", () => {
  test("accepts valid Less syntax with variables, mixins, and comments", () => {
    expect(
      validateLessContent(
        "// comment\n.header {\n  background: @xf-chromeBg;\n  .mixin();\n}\n",
      ),
    ).toBeUndefined();
  });

  test("rejects unclosed blocks, unexpected closing braces, unclosed comments/strings, and hygiene errors", () => {
    expect(validateLessContent(".a {\n  color: red;\n")).toContain(
      "unclosed '{'",
    );
    expect(validateLessContent(".a { color: red; }}\n")).toContain(
      "unexpected closing '}'",
    );
    expect(validateLessContent("/* unclosed\n.a { color: red; }\n")).toContain(
      "unclosed block comment",
    );
    expect(validateLessContent('.a { content: "unclosed; }\n')).toContain(
      "unclosed string literal",
    );
    expect(validateLessContent(".a {\n\tcolor: red;\n}\n")).toContain("tab");
    expect(validateLessContent(".a { color: red; }   \n")).toContain(
      "trailing whitespace",
    );
    expect(validateLessContent(".a { color: red; }\r\n")).toContain("CRLF");
    expect(validateLessContent(".a { color: red; }")).toContain(
      "final newline",
    );
  });
});

describe("checkCssFiles & checkRepository", () => {
  test("passes valid CSS, Tailwind v4 at-rules, CSS Modules :global, SCSS, and Less", async () => {
    await Bun.write(
      path.join(scratch, "valid.css"),
      '@import "tailwindcss";\n@theme { --color-brand: #123456; }\n:global(.btn) { color: var(--color-brand); }\n',
    );
    await Bun.write(
      path.join(scratch, "valid.scss"),
      "/* comment */\n.card { color: #fff; }\n",
    );
    await Bun.write(
      path.join(scratch, "valid.less"),
      "// Less comment\n.card { color: @brand; }\n",
    );

    const result = await checkCssFiles(
      ["valid.css", "valid.scss", "valid.less"],
      scratch,
    );
    expect(result).toEqual({ checked: 3, failures: [] });
  });

  test("rejects seeded invalid CSS negative fixtures (syntax, duplicate property, duplicate selector, deprecated property)", async () => {
    await Bun.write(
      path.join(scratch, "syntax-error.css"),
      ".broken { color: ;\n",
    );
    await Bun.write(
      path.join(scratch, "duplicate-prop.css"),
      ".dup { color: red; color: blue; }\n",
    );
    await Bun.write(
      path.join(scratch, "duplicate-selector.css"),
      ".box { color: red; }\n.box { background: blue; }\n",
    );
    await Bun.write(
      path.join(scratch, "deprecated-prop.css"),
      ".sr { clip: rect(0, 0, 0, 0); }\n",
    );
    await Bun.write(
      path.join(scratch, "broken.less"),
      ".unclosed {\n  color: @brand;\n",
    );

    const result = await checkCssFiles(
      [
        "syntax-error.css",
        "duplicate-prop.css",
        "duplicate-selector.css",
        "deprecated-prop.css",
        "broken.less",
      ],
      scratch,
    );
    expect(result.checked).toBe(5);
    expect(result.failures.length).toBeGreaterThanOrEqual(5);
    expect(
      result.failures.some((item) => item.includes("syntax-error.css")),
    ).toBe(true);
    expect(
      result.failures.some((item) =>
        item.includes("declaration-block-no-duplicate-properties"),
      ),
    ).toBe(true);
    expect(
      result.failures.some((item) => item.includes("no-duplicate-selectors")),
    ).toBe(true);
    expect(
      result.failures.some((item) => item.includes("property-no-deprecated")),
    ).toBe(true);
    expect(result.failures.some((item) => item.includes("broken.less"))).toBe(
      true,
    );
  });

  test("checkRepository filters tracked files and guards against vacuity", async () => {
    await Bun.write(path.join(scratch, "ok.css"), ".ok { color: #000; }\n");
    const ok = await checkRepository(["ok.css", "README.md"], scratch);
    expect(ok).toEqual({ checked: 1, failures: [] });

    await expect(checkRepository(["README.md"], scratch)).rejects.toThrow(
      "discovery rules are broken",
    );
  });

  test("CLI exits non-zero on seeded invalid CSS and zero on valid CSS", async () => {
    const scriptPath = path.join(import.meta.dir, "check-css-lint.ts");
    const validPath = path.join(scratch, "valid.css");
    const invalidPath = path.join(scratch, "invalid.css");
    await Bun.write(validPath, ".ok { color: #111; }\n");
    await Bun.write(invalidPath, ".bad { color: red; color: blue; }\n");

    const okResult = await runCliFileCheck(scriptPath, validPath);
    expect(okResult.exitCode).toBe(0);

    const badResult = await runCliFileCheck(scriptPath, invalidPath);
    expect(badResult.exitCode).toBe(1);
    expect(badResult.stderr).toContain(
      "declaration-block-no-duplicate-properties",
    );
  });
});
