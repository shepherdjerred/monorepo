import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { convertToTsx } from "@astrojs/astro2tsx";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findAstroFilesInTargets, isAstroPathIgnored } from "./astro-ignore.js";
import { lintAstroFiles } from "./astro-lint.js";
import {
  buildLineStarts,
  hasAstroHtmlDisableDirective,
  offsetToLineColumn,
  remapVirtualUtf16Offset,
  utf8ByteOffsetToUtf16,
} from "./astro-remap.js";
import { spawnOxlintProcess } from "./astro-shadow.js";

const localRequire = createRequire(import.meta.url);
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const oxlintJsBin = path.resolve(
  path.dirname(localRequire.resolve("oxlint/package.json")),
  "bin",
  "oxlint",
);
const oxlintConfigBinDir = path.join(pkgDir, "node_modules", ".bin");

const ASTRO_JSX_STUB_DTS = `declare module "astro/jsx-runtime" {
  export namespace JSX {
    type Element = HTMLElement | any;
    interface IntrinsicElements {
      [elemName: string]: Record<string, unknown>;
    }
  }
}
declare module "astro" {
  export type AstroGlobal<Props = Record<string, unknown>, _Component = unknown> = {
    props: Props;
    url: URL;
  };
}
`;

describe("astro-remap helpers", () => {
  it("converts UTF-8 byte offsets to UTF-16 code-unit offsets across multi-byte text", () => {
    const text = "const a = '—🚀';\nconst x = 1;\n";
    const xUtf16 = text.indexOf("const x");
    const xBytes = Buffer.byteLength(text.slice(0, xUtf16), "utf8");
    expect(xBytes).toBeGreaterThan(xUtf16);
    expect(utf8ByteOffsetToUtf16(text, xBytes)).toBe(xUtf16);
  });

  it("remaps frontmatter and template offsets while dropping synthetic wrapper regions", () => {
    const source = `---\nconst title = "Hello — 🚀";\n---\n<div>{title}</div>\n`;
    const converted = convertToTsx(source, {
      filename: "Demo.astro",
      ambientTypes: true,
    });
    const lineStarts = buildLineStarts(source);

    // Frontmatter `title` maps to line 2
    const fmIdx = converted.code.indexOf("title");
    const mappedFm = remapVirtualUtf16Offset(converted, fmIdx);
    expect(mappedFm).not.toBeNull();
    expect(offsetToLineColumn(lineStarts, mappedFm ?? 0)).toEqual({
      line: 2,
      column: 7,
    });

    // Synthetic `;{};<Fragment>` gap returns null
    expect(
      remapVirtualUtf16Offset(converted, converted.frontmatter.end),
    ).toBeNull();

    // Synthetic trailing `AstroComponent` declaration returns null (including dynamic `[role].astro` routes)
    const synthTailIdx = converted.code.indexOf("export default function");
    expect(remapVirtualUtf16Offset(converted, synthTailIdx)).toBeNull();

    const dynConverted = convertToTsx("---\nconst x = 1;\n---\n<p>{x}</p>\n", {
      filename: "[role].astro",
      ambientTypes: true,
    });
    const dynFnIdx = dynConverted.code.indexOf("_Role_AstroComponent");
    expect(dynFnIdx).toBeGreaterThan(-1);
    expect(remapVirtualUtf16Offset(dynConverted, dynFnIdx)).toBeNull();
  });

  it("matches HTML comment disable directives on preceding and current lines", () => {
    const tagNext = ["oxlint", "disable", "next", "line"].join("-");
    const tagLine = ["oxlint", "disable", "line"].join("-");
    const lines = [
      `<!-- ${tagNext} jsx-a11y/alt-text -- decorative -->`,
      `<img src="/hero.png" />`,
      `<img src="/icon.png" /> <!-- ${tagLine} alt-text -->`,
    ];
    expect(hasAstroHtmlDisableDirective(lines, 2, "jsx-a11y/alt-text")).toBe(
      true,
    );
    expect(
      hasAstroHtmlDisableDirective(lines, 2, "jsx-a11y/anchor-is-valid"),
    ).toBe(false);
    expect(hasAstroHtmlDisableDirective(lines, 3, "jsx-a11y/alt-text")).toBe(
      true,
    );
  });
});

const tmpDirs: string[] = [];

function createAstroFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "oxlint-astro-test-"));
  tmpDirs.push(dir);
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "preserve",
        jsxImportSource: "astro",
        noEmit: true,
      },
      include: ["src/**/*"],
    }),
  );
  writeFileSync(path.join(dir, "src", "env.d.ts"), ASTRO_JSX_STUB_DTS);
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tmpDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tmpDirs.length = 0;
});

describe("Oxlint backend selection", () => {
  it.each([undefined, "custom-tsgolint"])(
    "passes an explicit backend with OXLINT_TSGOLINT_PATH set to %s",
    async (override) => {
      vi.stubEnv("OXLINT_TSGOLINT_PATH", override);
      const dir = createAstroFixture({
        "print-backend.cjs":
          "process.stdout.write(process.env.OXLINT_TSGOLINT_PATH ?? '');",
      });
      const result = await spawnOxlintProcess({
        oxlintJsBin: path.join(dir, "print-backend.cjs"),
        oxlintConfigBinDir,
        args: [],
        cwd: dir,
        mode: "capture",
      });

      expect(result.exitCode).toBe(0);
      if (override === undefined) {
        const executable =
          process.platform === "win32" ? "tsgolint.exe" : "tsgolint";
        expect(path.basename(result.stdout)).toBe(executable);
        expect(existsSync(result.stdout)).toBe(true);
      } else {
        expect(result.stdout).toBe(override);
      }
    },
  );
});

describe("lintAstroFiles end-to-end", () => {
  it("reports zero false positives on clean .astro components including JSX maps and define:vars", async () => {
    const dir = createAstroFixture({
      "src/Clean.astro": `---
type Props = {
  items: string[];
  origin: string;
};

const { items, origin } = Astro.props;
---

<section aria-label="Items">
  <ul>
    {items.map((item) => (
      <li>{item}</li>
    ))}
  </ul>
</section>
<script is:inline define:vars={{ origin }}>
  if (origin.length > 0) {
    globalThis.document.title = origin;
  }
</script>
`,
    });

    const result = await lintAstroFiles({
      cwd: dir,
      targets: ["src"],
      oxlintJsBin,
      oxlintConfigBinDir,
      runZodCheck: true,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.errorCount).toBe(0);
    expect(result.warningCount).toBe(0);

    // Shadow cache directory must be cleaned up
    const cacheDir = path.join(dir, ".cache");
    if (existsSync(cacheDir)) {
      expect(readdirSync(cacheDir)).toEqual([]);
    }
  }, 30_000);

  it("catches type-aware, Zod, jsx-a11y, client script, and 2-rule astro template violations with exact remapped positions", async () => {
    const dir = createAstroFixture({
      "src/zod-stub.ts": `export type ZodType<T> = {
  parse: (input: unknown) => T;
};
export declare const StringSchema: ZodType<string>;
`,
      "src/Broken.astro": `---
import { StringSchema } from "./zod-stub.ts";

// Multi-byte UTF-8 comment — 🚀 before diagnostics
async function fetchData(): Promise<string> {
  return "ok";
}

fetchData();
const alreadyString: string = "hello";
const parsed = StringSchema.parse(alreadyString);
const fixed = "hello";
const impossible = fixed === "hello" ? parsed : "fallback";
---

<div set:html="<p>hi</p>" set:text="conflict"></div>
<img src="/banner.png" />
<p>{impossible}</p>
<script>
  window.setTimeout(() => {
    void 0;
  }, 0);
</script>
<style define:vars={{ unusedColor: "red" }}>
  p { color: blue; }
</style>
`,
    });

    const result = await lintAstroFiles({
      cwd: dir,
      targets: ["src"],
      oxlintJsBin,
      oxlintConfigBinDir,
      runZodCheck: true,
    });

    const byCode = new Map(result.diagnostics.map((d) => [d.code, d]));

    expect(byCode.get("typescript/no-floating-promises")).toMatchObject({
      filename: "src/Broken.astro",
      line: 9,
      severity: "error",
    });
    expect(byCode.get("custom-rules/no-redundant-zod-parse")).toMatchObject({
      filename: "src/Broken.astro",
      line: 11,
      severity: "error",
    });
    expect(byCode.get("typescript/no-unnecessary-condition")).toMatchObject({
      filename: "src/Broken.astro",
      line: 13,
      severity: "error",
    });
    expect(byCode.get("astro/no-conflict-set-directives")).toMatchObject({
      filename: "src/Broken.astro",
      line: 16,
      severity: "error",
    });
    expect(byCode.get("jsx-a11y/alt-text")).toMatchObject({
      filename: "src/Broken.astro",
      line: 17,
      severity: "error",
    });
    expect(byCode.get("unicorn/prefer-global-this")).toMatchObject({
      filename: "src/Broken.astro",
      line: 20,
      severity: "error",
    });
    expect(byCode.get("astro/no-unused-define-vars-in-style")).toMatchObject({
      filename: "src/Broken.astro",
      line: 24,
      severity: "error",
    });
  }, 30_000);

  it("respects inline HTML comment disable directives and ignores retired oxlint-suppressions.json", async () => {
    const tagNext = ["oxlint", "disable", "next", "line"].join("-");
    const dir = createAstroFixture({
      "src/Suppressed.astro": `---
const label = "demo";
---

<!-- ${tagNext} jsx-a11y/alt-text -- decorative -->
<img src="/decor.png" />
<p>{label}</p>
<img src="/unsuppressed-despite-json.png" />
`,
      "oxlint-suppressions.json": JSON.stringify({
        "src/Suppressed.astro": {
          "jsx-a11y/alt-text": { count: 1 },
        },
      }),
    });

    const result = await lintAstroFiles({
      cwd: dir,
      targets: ["src"],
      oxlintJsBin,
      oxlintConfigBinDir,
      runZodCheck: false,
    });

    expect(result.errorCount).toBe(1);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        filename: "src/Suppressed.astro",
        line: 8,
        code: "jsx-a11y/alt-text",
        severity: "error",
      }),
    ]);
  }, 30_000);
});

describe("isAstroPathIgnored", () => {
  it("matches rooted, nested, directory, and negated ignore patterns", () => {
    expect(
      isAstroPathIgnored("examples/preset/src/pages/index.astro", [
        "examples/**",
      ]),
    ).toBe(true);
    expect(isAstroPathIgnored("src/pages/index.astro", ["examples/**"])).toBe(
      false,
    );
    expect(
      isAstroPathIgnored("packages/frontend/src/Footer.astro", ["packages/**"]),
    ).toBe(true);
    expect(isAstroPathIgnored("a/example/Page.astro", ["**/example/**"])).toBe(
      true,
    );
    expect(isAstroPathIgnored("examples/Page.astro", ["examples/"])).toBe(true);
    expect(
      isAstroPathIgnored("examples/keep.astro", [
        "examples/**",
        "!examples/keep.astro",
      ]),
    ).toBe(false);
    expect(
      isAstroPathIgnored("examples/drop.astro", [
        "examples/**",
        "!examples/keep.astro",
      ]),
    ).toBe(true);
  });
});

describe("lintAstroFiles with an ignoring workspace config", () => {
  it("lints nothing when the workspace config ignores every .astro file", async () => {
    const dir = createAstroFixture({
      "example/src/Page.astro": `---
const label = "demo";
---

<img src="/decor.png" />
<p>{label}</p>
`,
      "oxlint.config.ts": `import { recommended } from ${JSON.stringify(
        pathToFileURL(path.join(pkgDir, "dist", "index.js")).href,
      )};\nexport default recommended({ extraIgnores: ["**/example/**"] });\n`,
    });

    const result = await lintAstroFiles({
      cwd: dir,
      targets: ["."],
      oxlintJsBin,
      oxlintConfigBinDir,
      runZodCheck: true,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.errorCount).toBe(0);
  }, 30_000);

  it("skips rooted config ignorePatterns (including template ESLint errors) while still checking non-ignored .astro files", async () => {
    const dir = createAstroFixture({
      "examples/preset/src/pages/Ignored.astro": `---
const label = "ignored";
---

<div set:html="<p>hi</p>" set:text="conflict"></div>
<img src="/ignored.png" />
<p>{label}</p>
`,
      "src/Active.astro": `---
const label = "active";
---

<img src="/missing-alt.png" />
<p>{label}</p>
`,
      "oxlint.config.ts": `import { recommended } from ${JSON.stringify(
        pathToFileURL(path.join(pkgDir, "dist", "index.js")).href,
      )};\nexport default recommended({ extraIgnores: ["examples/**"] });\n`,
    });

    const result = await lintAstroFiles({
      cwd: dir,
      targets: ["."],
      oxlintJsBin,
      oxlintConfigBinDir,
      runZodCheck: false,
    });

    expect(result.errorCount).toBe(1);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        filename: "src/Active.astro",
        line: 5,
        code: "jsx-a11y/alt-text",
        severity: "error",
      }),
    ]);
  }, 30_000);

  it("skips .astro files matching CLI ignorePatterns while still failing on non-ignored .astro files", async () => {
    const dir = createAstroFixture({
      "packages/frontend/src/Ignored.astro": `---
const label = "ignored";
---

<div set:html="<p>hi</p>" set:text="conflict"></div>
<img src="/ignored.png" />
<p>{label}</p>
`,
      "src/Active.astro": `---
const label = "active";
---

<div set:html="<p>hi</p>" set:text="conflict"></div>
<p>{label}</p>
`,
    });

    expect(
      findAstroFilesInTargets(dir, ["."], ["packages/**"]).map((f) =>
        path.relative(dir, f),
      ),
    ).toEqual([path.join("src", "Active.astro")]);

    const result = await lintAstroFiles({
      cwd: dir,
      targets: ["."],
      oxlintJsBin,
      oxlintConfigBinDir,
      ignorePatterns: ["packages/**"],
      runZodCheck: false,
    });

    expect(result.errorCount).toBeGreaterThan(0);
    expect(
      result.diagnostics.every((d) => d.filename === "src/Active.astro"),
    ).toBe(true);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        filename: "src/Active.astro",
        line: 5,
        code: "astro/no-conflict-set-directives",
        severity: "error",
      }),
    );
  }, 30_000);
});
