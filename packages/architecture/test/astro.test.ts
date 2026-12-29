import { rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractAstroScript } from "#src/astro.ts";
import {
  assertArchitectureFixtures,
  checkArchitecture,
  cruiseArchitectureFixtures,
} from "#src/cruise.ts";
import { cruiseModuleGraph } from "#src/measure.ts";
import { createTempPackage, writeSource } from "./temp-package.ts";

describe("extractAstroScript", () => {
  it("extracts frontmatter and bundled module scripts", () => {
    const source = [
      "---",
      'import Layout from "./Layout.astro";',
      'import { helper } from "../lib/helper.ts";',
      "---",
      "<Layout><p>{helper()}</p></Layout>",
      "<script>",
      '  import { init } from "../lib/client.ts";',
      "  init();",
      "</script>",
      '<script type="module">',
      '  import { track } from "../lib/analytics.ts";',
      "  track();",
      "</script>",
    ].join("\n");

    const extracted = extractAstroScript(source);

    expect(extracted).toContain('import Layout from "./Layout.astro";');
    expect(extracted).toContain('import { helper } from "../lib/helper.ts";');
    expect(extracted).toContain('import { init } from "../lib/client.ts";');
    expect(extracted).toContain('import { track } from "../lib/analytics.ts";');
  });

  it("ignores inline, define:vars, external, data, self-closing, and commented scripts", () => {
    const source = [
      "---",
      'import Layout from "./Layout.astro";',
      "---",
      "<Layout>",
      '  <script type="application/ld+json" is:inline set:html={jsonLd} />',
      '  <script is:inline>import "./inline-ignored.ts";</script>',
      '  <script define:vars={{ x: 1 }}>import "./vars-ignored.ts";</script>',
      '  <script src="/external.js">import "./external-ignored.ts";</script>',
      '  <script type="application/ld+json">{"@type":"WebSite"}</script>',
      '  <!-- <script>import "./commented-ignored.ts";</script> -->',
      '  <script>import "./real-client.ts";</script>',
      "</Layout>",
    ].join("\n");

    const extracted = extractAstroScript(source);

    expect(extracted).toContain('import Layout from "./Layout.astro";');
    expect(extracted).toContain('import "./real-client.ts";');
    expect(extracted).not.toContain("inline-ignored");
    expect(extracted).not.toContain("vars-ignored");
    expect(extracted).not.toContain("external-ignored");
    expect(extracted).not.toContain("commented-ignored");
    expect(extracted).not.toContain("@type");
  });

  it("handles files with no frontmatter and CRLF line endings", () => {
    const source = '<script>\r\nimport "./boot.ts";\r\n</script>\r\n';

    expect(extractAstroScript(source)).toBe('import "./boot.ts";');
    expect(extractAstroScript("<div>Static markup</div>\n")).toBe("");
  });
});

let packageRoot = "";

async function write(relativePath: string, contents: string): Promise<void> {
  await writeSource(packageRoot, relativePath, contents);
}

beforeEach(async () => {
  packageRoot = await createTempPackage();
});

afterEach(async () => {
  await rm(packageRoot, { recursive: true, force: true });
});

describe("Astro architecture checks", () => {
  it("cruises a pure .astro workspace without failing as vacuous", async () => {
    await rm(path.join(packageRoot, "src"), { recursive: true });
    await write(
      "src/layouts/Layout.astro",
      "---\n---\n<html><slot /></html>\n",
    );
    await write(
      "src/pages/index.astro",
      '---\nimport Layout from "../layouts/Layout.astro";\n---\n<Layout />\n',
    );

    const result = await checkArchitecture({ packageRoot, definition: {} });

    expect(result.errorCount).toBe(0);
    expect(result.modulesCruised).toBe(2);
  });

  it("fails an import cycle through .astro files and reports real .astro paths", async () => {
    await write(
      "src/components/A.astro",
      '---\nimport B from "./B.astro";\n---\n<B />\n',
    );
    await write(
      "src/components/B.astro",
      '---\nimport A from "./A.astro";\n---\n<A />\n',
    );

    const result = await checkArchitecture({ packageRoot, definition: {} });

    expect(result.errorCount).toBeGreaterThan(0);
    expect(result.report).toContain("no-circular");
    expect(result.report).toContain("src/components/A.astro");
    expect(result.report).toContain("src/components/B.astro");
    expect(result.report).not.toContain(".astro.ts");
  });

  it("fails a mixed .astro -> .ts -> .astro import cycle", async () => {
    await write(
      "src/components/Card.astro",
      '---\nimport { helper } from "./helper.ts";\n---\n<p>{helper}</p>\n',
    );
    await write(
      "src/components/helper.ts",
      'import Card from "./Card.astro";\n\nexport const helper = Card;\n',
    );

    const result = await checkArchitecture({ packageRoot, definition: {} });

    expect(result.errorCount).toBeGreaterThan(0);
    expect(result.report).toContain("no-circular");
    expect(result.report).toContain("src/components/Card.astro");
    expect(result.report).toContain("src/components/helper.ts");
  });

  it("fails a cycle introduced by a bundled <script> tag in an .astro file", async () => {
    await write(
      "src/components/Widget.astro",
      '<div></div>\n<script>\nimport { mount } from "./widget-client.ts";\nmount();\n</script>\n',
    );
    await write(
      "src/components/widget-client.ts",
      'import Widget from "./Widget.astro";\n\nexport const mount = () => Widget;\n',
    );

    const result = await checkArchitecture({ packageRoot, definition: {} });

    expect(result.errorCount).toBeGreaterThan(0);
    expect(result.report).toContain("no-circular");
    expect(result.report).toContain("src/components/Widget.astro");
  });
});

describe("Astro boundaries, fixtures, and module graph", () => {
  it("fails a forbidden layer boundary crossed via #src/* subpath imports and tsconfig paths", async () => {
    await write(
      "package.json",
      JSON.stringify({
        name: "astro-fixture",
        type: "module",
        imports: { "#src/*": "./src/*" },
      }),
    );
    await write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          module: "esnext",
          moduleResolution: "bundler",
          target: "esnext",
          allowImportingTsExtensions: true,
          noEmit: true,
          paths: { "@layouts/*": ["./src/layouts/*"] },
        },
      }),
    );
    await rm(path.join(packageRoot, "src"), { recursive: true });
    await write("src/layouts/Layout.astro", "---\n---\n<slot />\n");
    await write(
      "src/components/SubpathCard.astro",
      '---\nimport Layout from "#src/layouts/Layout.astro";\n---\n<Layout />\n',
    );
    await write(
      "src/components/AliasCard.astro",
      '---\nimport Layout from "@layouts/Layout.astro";\n---\n<Layout />\n',
    );
    await write(
      "src/pages/index.astro",
      '---\nimport Layout from "#src/layouts/Layout.astro";\n---\n<Layout />\n',
    );

    const result = await checkArchitecture({
      packageRoot,
      definition: {
        boundaries: [
          {
            name: "components-no-layouts",
            comment: "components must not depend on layouts",
            from: "components",
            to: ["layouts", "pages"],
          },
          {
            name: "layouts-no-pages",
            comment: "layouts must not depend on pages",
            from: "layouts",
            to: ["pages"],
          },
        ],
      },
    });

    expect(result.errorCount).toBe(2);
    expect(result.report).toContain(
      "components-no-layouts: src/components/SubpathCard.astro -> src/layouts/Layout.astro",
    );
    expect(result.report).toContain(
      "components-no-layouts: src/components/AliasCard.astro -> src/layouts/Layout.astro",
    );
  });

  it("respects typeImports: exempt for .astro frontmatter", async () => {
    await rm(path.join(packageRoot, "src"), { recursive: true });
    await write("src/server/types.ts", "export type Item = { id: string };\n");
    await write(
      "src/domain/View.astro",
      '---\nimport type { Item } from "../server/types.ts";\nconst item: Item = { id: "1" };\n---\n<p>{item.id}</p>\n',
    );

    const definition = {
      boundaries: [
        {
          name: "domain-is-pure",
          comment: "domain may only import types from server",
          from: "domain",
          to: ["server"],
          typeImports: "exempt" as const,
        },
        {
          name: "server-no-domain",
          comment: "server does not depend on domain",
          from: "server",
          to: ["domain"],
        },
      ],
    };

    const clean = await checkArchitecture({ packageRoot, definition });
    expect(clean.errorCount).toBe(0);

    await write(
      "src/domain/View.astro",
      '---\nimport { Item } from "../server/types.ts";\n---\n<p>{Item}</p>\n',
    );
    const failed = await checkArchitecture({ packageRoot, definition });
    expect(failed.errorCount).toBe(1);
    expect(failed.report).toContain(
      "domain-is-pure: src/domain/View.astro -> src/server/types.ts",
    );
  });

  it("proves boundaries with .astro negative fixtures", async () => {
    await write("src/pages/index.astro", "---\n---\n<p>Home</p>\n");
    await write(
      "architecture-fixtures/layouts-imports-pages.astro",
      '---\nimport Index from "../src/pages/index.astro";\n---\n<Index />\n',
    );

    const definition = {
      boundaries: [
        {
          name: "layouts-no-pages",
          comment: "layouts must not depend on pages",
          from: "layouts",
          to: ["pages"],
        },
      ],
    };

    const result = await cruiseArchitectureFixtures({
      packageRoot,
      definition,
    });
    expect(result.fixtureFiles).toEqual(["layouts-imports-pages.astro"]);
    expect(result.violatedRuleNames).toEqual(["negative-layouts-no-pages"]);
    expect(result.errorCount).toBe(1);
    await expect(
      assertArchitectureFixtures({ packageRoot, definition }),
    ).resolves.toBeUndefined();
  });

  it("includes .astro modules and edges in cruiseModuleGraph", async () => {
    await write("src/layouts/Layout.astro", "---\n---\n<slot />\n");
    await write(
      "src/pages/index.astro",
      '---\nimport Layout from "../layouts/Layout.astro";\nimport { rule } from "../domain/rules.ts";\n---\n<Layout>{rule}</Layout>\n',
    );

    const graph = await cruiseModuleGraph({ packageRoot, definition: {} });

    expect(graph.modules).toContain("src/layouts/Layout.astro");
    expect(graph.modules).toContain("src/pages/index.astro");
    expect(graph.edges).toContainEqual([
      "src/pages/index.astro",
      "src/layouts/Layout.astro",
    ]);
    expect(graph.edges).toContainEqual([
      "src/pages/index.astro",
      "src/domain/rules.ts",
    ]);
  });
});

describe("Astro JSONC tsconfig staging", () => {
  it("rebases JSONC tsconfigs with comments, trailing commas, and relative extends", async () => {
    await write(
      "tsconfig.base.json",
      JSON.stringify({
        compilerOptions: {
          module: "esnext",
          moduleResolution: "bundler",
          target: "esnext",
          allowImportingTsExtensions: true,
          noEmit: true,
        },
      }),
    );
    await write(
      "tsconfig.json",
      [
        "{",
        "  // JSONC comment",
        '  "extends": "./tsconfig.base.json",',
        '  "compilerOptions": {',
        '    "paths": {',
        '      "@/*": ["./src/*"],',
        "    },",
        "  },",
        "}",
      ].join("\n"),
    );
    await rm(path.join(packageRoot, "src"), { recursive: true });
    await write("src/layouts/Layout.astro", "---\n---\n<slot />\n");
    await write(
      "src/pages/index.astro",
      '---\nimport Layout from "@/layouts/Layout.astro";\n---\n<Layout />\n',
    );

    const result = await checkArchitecture({
      packageRoot,
      definition: {
        boundaries: [
          {
            name: "pages-no-layouts",
            comment: "test boundary through JSONC tsconfig alias",
            from: "pages",
            to: ["layouts"],
          },
          {
            name: "layouts-no-pages",
            comment: "layouts do not depend on pages",
            from: "layouts",
            to: ["pages"],
          },
        ],
      },
    });

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain(
      "pages-no-layouts: src/pages/index.astro -> src/layouts/Layout.astro",
    );
  });
});
