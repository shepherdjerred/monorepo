import { describe, expect, test } from "vitest";

import {
  type ClassifiedFile,
  evaluate,
  type ExemptionsFile,
  ExemptionsFileSchema,
  shrink,
} from "./allowlist.ts";
import { fileTypeOf, needsShebang } from "../../tools/quality-ratchet-files.ts";
import {
  gradleRun,
  runsTask,
  spotlessKotlinCovers,
  spotlessKotlinRoots,
} from "./gradle.ts";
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
  bunRunScripts,
  bunTypeScriptTargets,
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
      "php|format: no hole remains; remove the entry (bun run check-language-coverage --shrink)",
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

describe("enforce mode", () => {
  test("fails when a new unowned file is added for a type with no tool yet", () => {
    const allowlist: ExemptionsFile = {
      ...BASE,
      gaps: {
        ...BASE.gaps,
        "yaml|lint": { closes: "D-H5", files: { "packages/app": 1 } },
      },
    };
    const baseline = [
      ...TODAY,
      file("packages/app/config.yaml", "yaml", { format: ["oxfmt"] }),
    ];
    expect(evaluate(baseline, allowlist).errors).toEqual([]);

    const withNewInSameGroup = [
      ...baseline,
      file("packages/app/extra.yaml", "yaml", { format: ["oxfmt"] }),
    ];
    expect(evaluate(withNewInSameGroup, allowlist).errors).toEqual([
      expect.stringContaining(
        "yaml|lint|packages/app: 2 files have no lint tool; the allowlist records 1 (it only shrinks)",
      ),
    ]);

    const withNewInOtherGroup = [
      ...baseline,
      file(
        "packages/other/new.yaml",
        "yaml",
        { format: ["oxfmt"] },
        "packages/other",
      ),
    ];
    expect(evaluate(withNewInOtherGroup, allowlist).errors).toEqual([
      expect.stringContaining(
        "1 yaml file(s) in packages/other have no lint tool and no exemption",
      ),
    ]);
  });

  test("fails when a new unowned file of an unallowlisted type is added", () => {
    const errors = evaluate(
      [...TODAY, file("packages/app/script.ps1", "powershell")],
      BASE,
    ).errors;
    expect(errors).toEqual([
      expect.stringContaining(
        "1 powershell file(s) in packages/app have no format tool and no exemption",
      ),
      expect.stringContaining(
        "1 powershell file(s) in packages/app have no lint tool and no exemption",
      ),
    ]);
  });

  test("rejects uncounted gap entries without a files map", () => {
    expect(() =>
      ExemptionsFileSchema.parse({
        ...BASE,
        gaps: { "yaml|lint": { closes: "D-H5" } },
      }),
    ).toThrow();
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
    const ignored = gitignoreMatcher(["scripts/**"], "packages/a");
    expect(ignored("packages/a/scripts/run.ts")).toBe(true);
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

  test("a bun wrapper's package scripts count as commands", () => {
    expect(
      bunRunScripts(
        'runPackageScript("swift:format"); spawnSync(process.execPath, ["run", "swift:lint"]);',
      ),
    ).toEqual(["swift:format", "swift:lint"]);
    expect(
      bunTypeScriptTargets([
        "oxlint-run .",
        "bun lint.ts",
        "bun ../../scripts/ci/run-ci-test.ts",
      ]),
    ).toEqual(["lint.ts"]);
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
      {
        base: "",
        config: "scripts/oxlint.config.ts",
        targets: ["vitest.config.ts"],
      },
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
        {
          path: "packages/scout-for-lol/oxlint.config.ts",
          text: 'recommended({ ignores: [...defaults, "a"] })',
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

describe("gradle", () => {
  test("reads the build root and tasks of a gradle command segment", () => {
    expect(
      gradleRun(
        "mise exec -- gradle -p plugin spotlessCheck lint --console=plain",
      ),
    ).toEqual({
      root: "plugin",
      tasks: ["spotlessCheck", "lint"],
      excluded: [],
    });
    expect(
      gradleRun("./gradlew --project-dir=client/ :app:lint -x test"),
    ).toEqual({ root: "client", tasks: [":app:lint"], excluded: ["test"] });
    expect(gradleRun("gradle build")).toEqual({
      root: ".",
      tasks: ["build"],
      excluded: [],
    });
    expect(gradleRun("gradle -p ./plugin/ lint")?.root).toBe("plugin");
    expect(gradleRun("gradle -p ./ lint")?.root).toBe(".");
  });

  test("an excluded task is not run, even through the lint aggregate", () => {
    const skipSpotless = gradleRun("gradle -p plugin lint -x spotlessCheck");
    expect(runsTask(skipSpotless!, ["spotlessCheck", "lint"])).toBe(false);
    expect(runsTask(skipSpotless!, ["pmdMain", "lint"])).toBe(true);
    const skipPmd = gradleRun("gradle lint --exclude-task=:core:pmdMain");
    expect(runsTask(skipPmd!, ["pmdMain", "lint"])).toBe(false);
    expect(runsTask(skipPmd!, ["spotlessCheck", "lint"])).toBe(true);
  });

  test("ignores segments that only mention gradle or lint", () => {
    expect(gradleRun("bun run lint")).toBeUndefined();
    expect(gradleRun("echo gradle-lint")).toBeUndefined();
    expect(
      gradleRun("java '-Dorg.gradle.jvmargs=-Xmx3g' -jar lint.jar"),
    ).toBeUndefined();
    const run = gradleRun(
      "gradle -p plugin assemble '-Dorg.gradle.jvmargs=-Xmx3g -XX:+UseParallelGC' --console=plain",
    );
    expect(run?.tasks).toEqual(["assemble"]);
    expect(runsTask(run!, ["lint", "pmdMain"])).toBe(false);
    expect(
      runsTask({ root: ".", tasks: [":core:lint"], excluded: [] }, ["lint"]),
    ).toBe(true);
    expect(
      runsTask({ root: ".", tasks: ["lintFix"], excluded: [] }, ["lint"]),
    ).toBe(false);
  });

  test("reads ktfmt targets from the convention a build root applies", () => {
    const convention = `spotless {
  kotlinGradle {
    target("**/*.gradle.kts")
    targetExclude("**/build/**", "**/.gradle/**")
    ktfmt(v)
  }
  kotlin { target("build-logic/src/**/*.kt"); ktfmt(v) }
}`;
    const roots = spotlessKotlinRoots([
      {
        path: "packages/s/plugin/build-logic/src/main/kotlin/storm.kotlin-format.gradle.kts",
        text: convention,
      },
      {
        path: "packages/s/plugin/build-logic/src/main/kotlin/storm.java-conventions.gradle.kts",
        text: 'spotless { java { target("src/**/*.java") } }',
      },
      {
        path: "packages/s/plugin/build.gradle.kts",
        text: 'plugins { id("storm.kotlin-format") }',
      },
      { path: "packages/s/plugin/core/build.gradle.kts", text: "plugins {}" },
    ]);
    expect([...roots.keys()]).toEqual(["packages/s/plugin"]);
    const spec = roots.get("packages/s/plugin")!;
    expect(spec.excludes).toEqual(["**/build/**", "**/.gradle/**"]);
    const covers = (path: string): boolean =>
      spotlessKotlinCovers("packages/s/plugin", spec, path);
    expect(covers("packages/s/plugin/build.gradle.kts")).toBe(true);
    expect(covers("packages/s/plugin/core/build.gradle.kts")).toBe(true);
    expect(covers("packages/s/plugin/build-logic/src/main/kotlin/A.kt")).toBe(
      true,
    );
    expect(covers("packages/s/plugin/core/build/gen.gradle.kts")).toBe(false);
    expect(covers("packages/s/plugin/core/src/A.kt")).toBe(false);
    expect(covers("packages/s/client/build.gradle.kts")).toBe(false);
  });
});

const context: ReachContext = {
  oxfmtIgnored: gitignoreMatcher(["**/bin/"]),
  markdownlintIgnored: () => false,
  ruffExcluded: gitignoreMatcher(["vendor"]),
  pyrightExcluded: () => false,
  oxlint: () => false,
  workspace: (path) =>
    path.startsWith("packages/storm/")
      ? {
          dir: "packages/storm",
          commands: [
            "ruff format --check tools/learning",
            "mise exec -- gradle -p plugin spotlessCheck pmdMain",
            "mise exec -- gradle -p client lint --console=plain",
          ],
        }
      : undefined,
  spotlessKotlin: new Map([
    [
      "packages/storm/plugin",
      {
        targets: ["**/*.gradle.kts", "build-logic/src/**/*.kt"],
        excludes: ["**/build/**"],
      },
    ],
  ]),
  phpstanPaths: new Map([["packages/forum", ["addon"]]]),
  helmChartMetadata: new Set(),
};

describe("workspace markup and database lint coverage", () => {
  test.each([
    [
      'stylelint --max-warnings 0 "src/**/*.css"',
      "src/client/inbox.css",
      "css",
      {
        covered: ["Stylelint", "check-css-lint"],
        uncovered: ["check-css-lint"],
      },
    ],
    [
      "html-validate --max-warnings 0 index.html",
      "index.html",
      "html",
      {
        covered: ["HTML Validate", "check-html-lint"],
        uncovered: ["check-html-lint"],
      },
    ],
    [
      "uvx --from sqlfluff==4.5.0 sqlfluff lint --dialect postgres --templater raw --rules core prisma/migrations",
      "prisma/migrations/0001_init/migration.sql",
      "sql",
      { covered: ["SQLFluff"], uncovered: [] },
    ],
    [
      "uv tool run --from sqlfluff==4.5.0 sqlfluff lint --dialect postgres --templater raw --rules core prisma/migrations/0001_init",
      "prisma/migrations/0001_init/migration.sql",
      "sql",
      { covered: ["SQLFluff"], uncovered: [] },
    ],
  ] as const)(
    "tracks the named targets of %s",
    (command, target, type, expected) => {
      const withCommand = {
        ...context,
        workspace: () => ({ dir: "packages/app", commands: [command] }),
      };
      expect(
        toolsReaching(`packages/app/${target}`, type, "lint", withCommand),
      ).toEqual([...expected.covered]);
      expect(
        toolsReaching(
          `packages/app/uncovered/${target}`,
          type,
          "lint",
          withCommand,
        ),
      ).toEqual([...expected.uncovered]);
    },
  );

  test("credits HTML Validate alongside root check-html-lint for named HTML targets", () => {
    const withCommand = {
      ...context,
      workspace: () => ({
        dir: "packages/app",
        commands: ["html-validate --max-warnings 0 index.html"],
      }),
    };
    expect(
      toolsReaching("packages/app/index.html", "html", "lint", withCommand),
    ).toEqual(["HTML Validate", "check-html-lint"]);
    expect(
      toolsReaching(
        "packages/app/uncovered/index.html",
        "html",
        "lint",
        withCommand,
      ),
    ).toEqual(["check-html-lint"]);
  });

  test("credits Helm only for metadata staged by chart lint", () => {
    const chart = "packages/homelab/src/cdk8s/helm/support/Chart.yaml";
    const linted = { ...context, helmChartMetadata: new Set([chart]) };
    expect(toolsReaching(chart, "yaml", "lint", linted)).toEqual([
      "helm lint",
      "check-yaml-lint",
    ]);
    expect(
      toolsReaching(chart.replace("Chart", "values"), "yaml", "lint", linted),
    ).toEqual(["check-yaml-lint"]);
  });
});

describe("owners", () => {
  test("only credits production Storm migrations when CI runs their SQLite check", () => {
    const dir = "packages/the-storm";
    const command = "bun scripts/lint-migrations.ts";
    const owners = (path: string, commands: string[]) =>
      toolsReaching(`${dir}/plugin/${path}`, "sql", "lint", {
        ...context,
        workspace: () => ({ dir, commands }),
      });
    const main = "src/main/resources/db/migration";
    const towns = `modules/towns/${main}/towns/V1__init.sql`;
    const expected = ["SQLite (Storm Flyway migrations)"];
    expect(owners(towns, [command])).toEqual(expected);
    expect(owners(`core/${main}/core/V1__init.sql`, [command])).toEqual(
      expected,
    );
    expect(owners(towns, ["mise exec -- gradle -p plugin lint"])).toEqual([]);
    expect(owners(towns.replace("/main/", "/test/"), [command])).toEqual([]);
    expect(
      owners("modules/snd/src/test/resources/legacy/V2__old.sql", [command]),
    ).toEqual([]);
  });

  test.each([
    ["bun scripts/php-format.ts --check", ["PHP-CS-Fixer"]],
    ["bun scripts/php-format.ts", []],
  ])("%s formats PHP for CI: %j", (command, tools) => {
    expect(
      toolsReaching("packages/forum/a.php", "php", "format", {
        ...context,
        workspace: () => ({ dir: "packages/forum", commands: [command] }),
      }),
    ).toEqual(tools);
  });

  test.each([
    ["bun scripts/php-analyse.ts", "addon/a.php", ["PHPStan"]],
    ["bun scripts/php-analyse.ts", "stubs/a.php", []],
    ["bun scripts/php-analyse.ts --update-baseline", "addon/a.php", []],
  ])("%s lints %s for CI: %j", (command, path, tools) => {
    expect(
      toolsReaching(`packages/forum/${path}`, "php", "lint", {
        ...context,
        workspace: () => ({ dir: "packages/forum", commands: [command] }),
      }),
    ).toEqual(tools);
  });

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
      toolsReaching("packages/storm/client/B.java", "java", "lint", context),
    ).toEqual(["PMD, Error Prone"]);
    expect(
      toolsReaching("packages/storm/client/B.java", "java", "format", context),
    ).toEqual(["Spotless"]);
    // Outside every Gradle build root: no Gradle run reaches it.
    expect(
      toolsReaching("packages/storm/tools/C.java", "java", "lint", context),
    ).toEqual([]);
    expect(
      toolsReaching(
        "packages/storm/plugin/core/build.gradle.kts",
        "kotlin",
        "format",
        context,
      ),
    ).toEqual(["Spotless (ktfmt)"]);
    expect(
      toolsReaching(
        "packages/storm/plugin/build-logic/src/main/kotlin/A.kt",
        "kotlin",
        "format",
        context,
      ),
    ).toEqual(["Spotless (ktfmt)"]);
    expect(
      toolsReaching(
        "packages/storm/plugin/core/src/main/kotlin/A.kt",
        "kotlin",
        "format",
        context,
      ),
    ).toEqual([]);
    expect(
      toolsReaching(
        "packages/storm/tools/learning/a.py",
        "python",
        "format",
        context,
      ),
    ).toEqual(["ruff format"]);
    // The root `ruff format --check .` reaches stubs and every directory, but
    // not what ruff.toml excludes.
    expect(
      toolsReaching("packages/a/b.pyi", "python", "format", context),
    ).toEqual(["ruff format"]);
    expect(toolsReaching("vendor/a.py", "python", "format", context)).toEqual(
      [],
    );
    // An extensionless script is Python when its shebang says so.
    const cli = { path: "bin/tool", firstLine: "#!/usr/bin/python3" };
    expect(toolsReaching(cli, "python", "lint", context)).toEqual([
      "ruff",
      "pyright",
    ]);
    expect(toolsReaching(cli, "python", "format", context)).toEqual([
      "ruff format",
    ]);
    expect(toolsReaching("bin/tool", "python", "lint", context)).toEqual([]);
    expect(
      toolsReaching(
        "packages/a/prisma/schema.prisma",
        "prisma",
        "format",
        context,
      ),
    ).toEqual(["prisma format"]);
    expect(
      toolsReaching(
        "packages/a/prisma/schema.prisma",
        "prisma",
        "lint",
        context,
      ),
    ).toEqual(["prisma validate"]);
    expect(
      toolsReaching("sandbox/a/schema.prisma", "prisma", "lint", context),
    ).toEqual([]);
    expect(toolsReaching("scripts/a.sh", "shell", "lint", context)).toEqual([
      "shellcheck",
    ]);
    // An extensionless script is shellcheck's when its shebang says POSIX shell;
    // zsh, chezmoi templates and sandbox scratch are not.
    expect(
      toolsReaching(
        { path: "bin/tool", firstLine: "#!/usr/bin/env bash" },
        "shell",
        "lint",
        context,
      ),
    ).toEqual(["shellcheck"]);
    expect(
      toolsReaching(
        { path: "bin/tool", firstLine: "#!/bin/zsh" },
        "shell",
        "lint",
        context,
      ),
    ).toEqual([]);
    expect(
      toolsReaching(
        { path: "bin/tool.tmpl", firstLine: "#!/bin/sh" },
        "shell",
        "lint",
        context,
      ),
    ).toEqual([]);
    expect(
      toolsReaching(
        { path: "sandbox/bin/tool", firstLine: "#!/bin/sh" },
        "shell",
        "lint",
        context,
      ),
    ).toEqual([]);
    expect(toolsReaching("Dockerfile", "dockerfile", "lint", context)).toEqual([
      "hadolint",
    ]);
    // The root `golangci-lint fmt --diff` reaches every Go file, module or not.
    expect(
      toolsReaching(
        "packages/homelab/images/velero-plugin/a.go",
        "go",
        "format",
        context,
      ),
    ).toEqual(["gofumpt, goimports (golangci-lint fmt)"]);
    expect(toolsReaching("a.png", undefined, "lint", context)).toEqual([]);
  });
});

describe("unwiredRootTools", () => {
  test("root tools must be wired into VERIFY_TASKS", () => {
    const scripts = {
      "format:check": "oxfmt --check .",
      markdownlint: "x",
      shellcheck: "x",
      shfmt: "x",
      hadolint: "x",
      ruff: "x",
      pyright: "x",
      "check-prisma-schemas": "x",
      "golangci-fmt": "x",
      psscriptanalyzer: "x",
      "swift-format": "x",
      "check-xml-wellformed": "x",
      "check-yaml-lint": "x",
      "check-css-lint": "x",
      "check-js-lint": "x",
      "check-html-lint": "x",
      "check-toml-lint": "x",
      "check-terraform-format": "x",
    };
    expect(unwiredRootTools(scripts, Object.keys(scripts))).toEqual([]);
    expect(unwiredRootTools(scripts, ["format:check"])).toHaveLength(22);
  });
});
