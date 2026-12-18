import { describe, expect, test } from "vitest";

import {
  type ClassifiedFile,
  evaluate,
  type ExemptionsFile,
  ExemptionsFileSchema,
  shrink,
} from "./allowlist.ts";
import { fileTypeOf, needsShebang } from "../../tools/quality-ratchet-files.ts";
import { groupOf } from "./index.ts";
import {
  configIgnores,
  literalArray,
  oxlintReach,
  oxlintRuns,
  staleComputedIgnores,
} from "./oxlint.ts";
import {
  type ReachContext,
  toolsReaching,
  unwiredRootTools,
} from "./owners.ts";
import { gitignoreMatcher, globMatcher, targetCovers } from "./patterns.ts";
import {
  ciScriptBodies,
  commandSegments,
  laneScripts,
  ownerWorkspace,
} from "./workspaces.ts";

function file(
  path: string,
  type: ClassifiedFile["type"],
  tools: Partial<ClassifiedFile["tools"]> = {},
  group = "packages/app",
): ClassifiedFile {
  return { path, type, group, tools: { format: [], lint: [], ...tools } };
}

const BASE: ExemptionsFile = {
  version: 1,
  exemptions: [
    { pattern: "**/*.png", aspect: "both", reason: "image asset" },
    { pattern: "**/*.json", aspect: "lint", reason: "validated by its owner" },
  ],
  gaps: {
    "php|format": { closes: "D-X", files: { "packages/forum": 2 } },
  },
};

const TODAY: ClassifiedFile[] = [
  file("packages/app/logo.png", undefined),
  file("packages/app/data.json", "json", { format: ["oxfmt"] }),
  file("packages/app/index.ts", "typescript", {
    format: ["oxfmt"],
    lint: ["oxlint"],
  }),
  file("packages/forum/a.php", "php", { lint: ["phpstan"] }, "packages/forum"),
  file("packages/forum/b.php", "php", { lint: ["phpstan"] }, "packages/forum"),
];

describe("evaluate", () => {
  test("passes when every hole is exempt or allowlisted at its exact count", () => {
    expect(evaluate(TODAY, BASE).errors).toEqual([]);
  });

  test("fails on a new file type with no tool and no exemption", () => {
    const errors = evaluate(
      [...TODAY, file("packages/app/model.weird", undefined)],
      BASE,
    ).errors;
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain(
      "have no file type, so no format tool, and no exemption",
    );
    expect(errors[0]).toContain("packages/app/model.weird");
  });

  test("fails on a typed file in a group the allowlist does not list", () => {
    const errors = evaluate(
      [...TODAY, file("packages/app/c.php", "php", { lint: ["phpstan"] })],
      BASE,
    ).errors;
    expect(errors).toEqual([
      expect.stringContaining(
        "1 php file(s) in packages/app have no format tool and no exemption",
      ),
    ]);
  });

  test("fails when an allowlisted group grows", () => {
    const errors = evaluate(
      [
        ...TODAY,
        file(
          "packages/forum/c.php",
          "php",
          { lint: ["phpstan"] },
          "packages/forum",
        ),
      ],
      BASE,
    ).errors;
    expect(errors).toEqual([
      expect.stringContaining(
        "php|format|packages/forum: 3 files have no format tool; the allowlist records 2",
      ),
    ]);
  });

  test("fails when an allowlisted count is higher than what remains (shrink-only)", () => {
    const fixed = TODAY.map((item) =>
      item.path === "packages/forum/b.php"
        ? file(
            item.path,
            "php",
            { format: ["php-cs-fixer"], lint: ["phpstan"] },
            "packages/forum",
          )
        : item,
    );
    expect(evaluate(fixed, BASE).errors).toEqual([
      expect.stringContaining("1 files remain; lower the allowlist from 2"),
    ]);
  });

  test("fails on an allowlisted group with no hole left", () => {
    const fixed = TODAY.filter((item) => item.type !== "php");
    expect(evaluate(fixed, BASE).errors).toEqual([
      "php|format|packages/forum: no hole remains; remove the entry (bun run check-language-coverage --shrink)",
    ]);
  });

  test("fails on an exemption that no longer matches a file without a tool", () => {
    const errors = evaluate(
      TODAY.filter((item) => item.type !== undefined),
      BASE,
    ).errors;
    expect(errors).toEqual([
      'exemption "**/*.png" (both) matches no file that lacks a tool; remove it',
    ]);
  });

  test("rejects a duplicate exemption", () => {
    const duplicated = {
      ...BASE,
      exemptions: [...BASE.exemptions, BASE.exemptions[0]!],
    };
    expect(evaluate(TODAY, duplicated).errors).toContain(
      "duplicate exemption: **/*.png|both",
    );
  });
});

describe("shrink", () => {
  test("lowers counts and drops closed groups, never raising one", () => {
    const grown = [
      ...TODAY,
      file("packages/forum/c.php", "php", {}, "packages/forum"),
    ];
    expect(shrink(BASE, evaluate(grown, BASE)).gaps).toEqual(BASE.gaps);
    const fixed = TODAY.filter((item) => item.path !== "packages/forum/b.php");
    expect(shrink(BASE, evaluate(fixed, BASE)).gaps).toEqual({
      "php|format": { closes: "D-X", files: { "packages/forum": 1 } },
    });
    expect(
      shrink(
        BASE,
        evaluate(
          TODAY.filter((item) => item.type !== "php"),
          BASE,
        ),
      ).gaps,
    ).toEqual({});
  });
});

describe("exemptions.json", () => {
  test("parses, and every gap key names a known type and aspect", async () => {
    const parsed = ExemptionsFileSchema.parse(
      await Bun.file(`${import.meta.dir}/exemptions.json`).json(),
    );
    expect(Object.keys(parsed.gaps).length).toBeGreaterThan(0);
    expect(() =>
      ExemptionsFileSchema.parse({
        ...parsed,
        gaps: { "cobol|lint": { closes: "x", files: { a: 1 } } },
      }),
    ).toThrow();
  });
});

describe("fileTypeOf", () => {
  test.each([
    ["src/a.ts", undefined, "typescript"],
    ["src/a.MJS", undefined, "javascript"],
    ["Dockerfile", undefined, "dockerfile"],
    ["ci/Dockerfile.ci", undefined, "dockerfile"],
    ["server/Dockerfile.dockerignore", undefined, undefined],
    ["dot_zshrc.tmpl", undefined, "chezmoi-template"],
    ["packages/dotfiles/dot_bashrc", undefined, "shell"],
    ["bin/executable_cal", "#!/usr/bin/env python3", "python"],
    ["bin/tool", "#!/bin/bash", "shell"],
    ["bin/tool", "#!/usr/bin/env fish", "fish"],
    ["bin/tool", "#!/usr/bin/env bun", "typescript"],
    ["bin/tool", "plain text", undefined],
    ["assets/logo.png", undefined, undefined],
  ])("%s (%s) is %s", (path, firstLine, expected) => {
    expect(fileTypeOf(path, firstLine)).toBe(expected);
  });

  test("reads a shebang only for a name with no extension", () => {
    expect(needsShebang("bin/tool")).toBe(true);
    expect(needsShebang(".gitignore")).toBe(true);
    expect(needsShebang("bin/tool.sh")).toBe(false);
    expect(needsShebang("Dockerfile")).toBe(false);
  });
});

describe("patterns", () => {
  test("gitignore patterns match at any depth unless anchored, and the last match wins", () => {
    const ignored = gitignoreMatcher([
      "dist/",
      "build/",
      "!packages/mc-harness/src/build/",
      "*.lock",
      "packages/x/only.ts",
    ]);
    expect(ignored("packages/the-storm/plugin/dist/src/A.java")).toBe(true);
    expect(ignored("packages/a/build/out.js")).toBe(true);
    expect(ignored("packages/mc-harness/src/build/pipeline.ts")).toBe(false);
    expect(ignored("deep/bun.lock")).toBe(true);
    expect(ignored("packages/x/only.ts")).toBe(true);
    expect(ignored("packages/y/packages/x/only.ts")).toBe(false);
    expect(ignored("packages/a/distance.ts")).toBe(false);
  });

  test("gitignore patterns resolve against their config's directory", () => {
    const ignored = gitignoreMatcher(["scripts/**"], "packages/monarch");
    expect(ignored("packages/monarch/scripts/run.ts")).toBe(true);
    expect(ignored("scripts/run.ts")).toBe(false);
  });

  test("globs and targets", () => {
    expect(globMatcher(["**/dist/**"])("a/dist/b.md")).toBe(true);
    expect(targetCovers("packages/a", ".", "packages/a/src/x.ts")).toBe(true);
    expect(targetCovers("packages/a", "src", "packages/a/src/x.ts")).toBe(true);
    expect(targetCovers("packages/a", "src", "packages/a/srcx/x.ts")).toBe(
      false,
    );
    expect(
      targetCovers(
        "packages/a",
        "scripts/lib/*.ts",
        "packages/a/scripts/lib/x.ts",
      ),
    ).toBe(true);
    expect(
      targetCovers("packages/a", "scripts/x.ts", "packages/a/scripts/y.ts"),
    ).toBe(false);
  });
});

describe("workspaces", () => {
  test("follow transit tasks, pre hooks and bun run", () => {
    const bodies = ciScriptBodies(
      {
        "lint:ts": "oxlint-run .",
        "lint:jvm": "gradle spotlessCheck",
        typecheck: "tsc --noEmit",
        pretypecheck: "bun run lint:bootstrap",
        "lint:bootstrap": "oxlint-run scripts/ci",
        test: "vitest",
        unused: "swiftlint lint",
        // A transit task runs no script, so Bun never runs its pre hook.
        prelint: "swiftlint lint",
      },
      { lint: ["lint:ts", "lint:jvm"] },
      ["lint", "typecheck"],
    );
    expect(bodies.toSorted()).toEqual([
      "bun run lint:bootstrap",
      "gradle spotlessCheck",
      "oxlint-run .",
      "oxlint-run scripts/ci",
      "tsc --noEmit",
    ]);
  });

  test("split commands and read lane scripts", () => {
    expect(commandSegments("a && b; c || d | e")).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
    expect(
      laneScripts(
        '"bun --no-install run --cwd packages/x format:swift:check",',
      ),
    ).toEqual([{ dir: "packages/x", script: "format:swift:check" }]);
  });

  test("the deepest workspace owns a path, and groups fall back to the package", () => {
    const workspaces = [
      { dir: "packages/scout", commands: [] },
      { dir: "packages/scout/packages/app", commands: [] },
    ];
    expect(
      ownerWorkspace(workspaces, "packages/scout/packages/app/a.ts")?.dir,
    ).toBe("packages/scout/packages/app");
    expect(ownerWorkspace(workspaces, "packages/scoutx/a.ts")).toBeUndefined();
    expect(groupOf(workspaces, "packages/errors-go/main.go")).toBe(
      "packages/errors-go",
    );
    expect(groupOf(workspaces, "ci/scripts/a.py")).toBe("ci");
    expect(groupOf(workspaces, "ruff.toml")).toBe(".");
  });
});

const PRESET = `export const defaultIgnorePatterns: readonly string[] = [
  "**/dist/**/*",
  "**/*.astro",
  "**/*.js",
];`;

describe("oxlint", () => {
  test("parses runs, configs and targets", () => {
    expect(
      oxlintRuns({
        dir: "packages/scout/packages/app",
        commands: [
          "oxlint-run -c ../../oxlint.config.ts src .storybook --max-warnings=0",
          "bun tools/lint-ci-scripts.ts",
          "check-architecture",
        ],
      }),
    ).toEqual([
      {
        base: "packages/scout/packages/app",
        config: "packages/scout/oxlint.config.ts",
        targets: ["src", ".storybook"],
      },
      { base: "ci", config: "scripts/oxlint.config.ts", targets: ["scripts"] },
    ]);
  });

  test("reads ignore lists from source and refuses computed ones", () => {
    const ignores = configIgnores(PRESET, [
      {
        path: "packages/a/oxlint.config.ts",
        text: 'recommended({ extraIgnores: ["scripts/**", // why\n "x.ts"] })',
      },
      {
        path: "packages/b/oxlint.config.ts",
        text: 'recommended({ ignores: ["only/**"] })',
      },
    ]);
    expect(ignores.get("packages/a/oxlint.config.ts")).toEqual([
      "**/dist/**/*",
      "**/*.astro",
      "**/*.js",
      "scripts/**",
      "x.ts",
    ]);
    expect(ignores.get("packages/b/oxlint.config.ts")).toEqual(["only/**"]);
    expect(() =>
      literalArray(
        'ignores: [...defaults, "a"]',
        String.raw`\bignores\s*:`,
        "c.ts",
      ),
    ).toThrow(/COMPUTED_IGNORES/u);
    expect(
      staleComputedIgnores([
        {
          path: "packages/mc-harness/oxlint.config.ts",
          text: 'recommended({ ignores: ["a"] })',
        },
      ]),
    ).toEqual([
      "COMPUTED_IGNORES entry is no longer needed: packages/mc-harness/oxlint.config.ts",
    ]);
  });

  test("reaches what a run names and its config does not ignore", () => {
    const ignores = configIgnores(PRESET, [
      {
        path: "packages/a/oxlint.config.ts",
        text: 'recommended({ extraIgnores: ["scripts/**"] })',
      },
    ]);
    const reach = oxlintReach(
      [{ base: "packages/a", config: undefined, targets: ["src", "scripts"] }],
      ignores,
    );
    expect(reach("packages/a/src/x.ts", "ts")).toBe(true);
    expect(reach("packages/a/src/page.astro", "astro")).toBe(true);
    expect(reach("packages/a/src/legacy.js", "js")).toBe(false);
    expect(reach("packages/a/scripts/x.ts", "ts")).toBe(false);
    expect(reach("packages/a/test/x.ts", "ts")).toBe(false);
    expect(reach("packages/a/src/dist/x.ts", "ts")).toBe(false);
    expect(reach("packages/a/src/x.py", "py")).toBe(false);
  });
});

describe("owners", () => {
  const context: ReachContext = {
    oxfmtIgnored: gitignoreMatcher(["**/bin/"]),
    markdownlintIgnored: () => false,
    ruffExcluded: () => false,
    pyrightExcluded: () => false,
    oxlint: () => false,
    workspace: (path) =>
      path.startsWith("packages/storm/")
        ? {
            dir: "packages/storm",
            commands: [
              "ruff format --check tools/learning",
              "gradle -p plugin spotlessCheck pmdMain",
            ],
          }
        : undefined,
    golangciFormatters: new Set(),
  };

  test("maps a file to the tools that reach it", () => {
    expect(
      toolsReaching("packages/a/src/x.ts", "typescript", "format", context),
    ).toEqual(["oxfmt"]);
    expect(
      toolsReaching("packages/a/bin/x.ts", "typescript", "format", context),
    ).toEqual([]);
    expect(
      toolsReaching("packages/storm/plugin/A.java", "java", "lint", context),
    ).toEqual(["PMD, Error Prone"]);
    expect(
      toolsReaching(
        "packages/storm/tools/learning/a.py",
        "python",
        "format",
        context,
      ),
    ).toEqual(["ruff format"]);
    expect(
      toolsReaching(
        "packages/storm/tools/other/a.py",
        "python",
        "format",
        context,
      ),
    ).toEqual([]);
    expect(toolsReaching("scripts/a.sh", "shell", "lint", context)).toEqual([
      "shellcheck",
    ]);
    expect(toolsReaching("Dockerfile", "dockerfile", "lint", context)).toEqual([
      "hadolint",
    ]);
    expect(toolsReaching("a.png", undefined, "lint", context)).toEqual([]);
  });

  test("root tools must be wired into VERIFY_TASKS", () => {
    const scripts = {
      "format:check": "oxfmt --check .",
      markdownlint: "x",
      shellcheck: "x",
      hadolint: "x",
      ruff: "x",
      pyright: "x",
    };
    expect(unwiredRootTools(scripts, Object.keys(scripts))).toEqual([]);
    expect(unwiredRootTools(scripts, ["format:check"])).toHaveLength(5);
  });
});
