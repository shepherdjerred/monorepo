import { describe, expect, test } from "vitest";
import { EXCLUDED_PATH_PREFIXES, isInScope } from "./quality-ratchet-files.ts";
import { RULES } from "./quality-ratchet-rules.ts";
import {
  countFile,
  countFiles,
  judgeRule,
  languageOf,
  parseBaseline,
  parseStagedListing,
  staleExclusions,
  suppressionFiles,
} from "./quality-ratchet.ts";

/**
 * One seeded violation per rule and language: each line must be counted, or
 * the ratchet would let that form of suppression in unnoticed. Fragments are
 * joined so this file does not itself spell the directives.
 */
const SEEDED: readonly (readonly [key: string, path: string, line: string])[] =
  [
    [
      "eslint-disable",
      "packages/a/src/x.ts",
      "// eslint" + "-disable-next-line",
    ],
    ["eslint-disable", "packages/a/src/x.tsx", "{/* oxlint" + "-disable */}"],
    ["ts-suppressions", "packages/a/src/x.ts", "// @ts" + "-expect-error"],
    ["ts-suppressions", "packages/a/src/x.tsx", "{/* @ts" + "-ignore */}"],
    ["prettier-ignore", "packages/a/x.yaml", "# prettier" + "-ignore"],
    ["prettier-ignore", "packages/a/x.md", "<!-- oxfmt" + "-ignore -->"],
    ["linter-disable", "packages/a/x.ts", "// deno-lint" + "-ignore"],
    ["linter-disable", "packages/a/x.css", "/* stylelint" + "-disable */"],
    ["linter-disable", "packages/a/x.md", "<!-- markdownlint" + "-disable -->"],
    ["linter-disable", "packages/a/x.mdx", "{/* markdownlint" + "-disable */}"],
    ["linter-disable", "packages/a/x.yml", "# yamllint" + " disable-line"],
    ["linter-disable", "packages/a/x.sql", "-- squawk" + "-ignore"],
    ["linter-disable", "packages/a/x.lua", "-- stylua" + ": ignore"],
    ["linter-disable", "packages/a/x.tf", "# tflint" + "-ignore: rule"],
    ["coverage-ignore", "packages/a/x.ts", "/* v8" + " ignore next */"],
    ["coverage-ignore", "packages/a/x.py", "x = 1  # pragma" + ": no cover"],
    ["rust-allow", "packages/a/src/x.rs", "#[allow" + "(dead_code)]"],
    ["rust-allow", "packages/a/src/x.rs", "#[cfg_attr(test, allow" + "(x))]"],
    ["rust-allow", "packages/a/src/x.rs", "#[rustfmt" + "::skip]"],
    ["rust-expect", "packages/a/src/x.rs", "#![expect" + '(x, reason = "y")]'],
    [
      "rust-expect",
      "packages/a/src/x.rs",
      "#[cfg_attr(not(a), expect" + "(x))]",
    ],
    [
      "java-suppressions",
      "packages/a/dist/X.java",
      "@Suppress" + 'Warnings("NullAway")',
    ],
    ["java-suppressions", "packages/a/X.java", "int x; // NO" + "PMD"],
    ["java-suppressions", "packages/a/build.gradle.kts", "@Suppress" + '("x")'],
    [
      "java-null-unmarked",
      "packages/a/x/package-info.java",
      "@Null" + "Unmarked",
    ],
    [
      "java-null-unmarked",
      "packages/a/X.java",
      "@org.jspecify.annotations.Null" + "Unmarked",
    ],
    [
      "swift-suppressions",
      "packages/a/X.swift",
      "// swiftlint" + ":disable all",
    ],
    ["swift-suppressions", "packages/a/X.swift", "// swift-format" + "-ignore"],
    [
      "csharp-suppressions",
      "packages/a/X.cs",
      "#pragma warning" + " disable CA1000",
    ],
    [
      "csharp-suppressions",
      "packages/a/X.ps1",
      "[Diagnostics.CodeAnalysis.Suppress" + "MessageAttribute()]",
    ],
    ["python-suppressions", "packages/a/x.py", "import os  # no" + "qa: F401"],
    ["python-suppressions", "packages/a/x.pyi", "x: int  # type" + ": ignore"],
    ["go-suppressions", "packages/a/x.go", "f() //no" + "lint:errcheck"],
    ["go-suppressions", "packages/a/x.go", "f() // #no" + "sec"],
    [
      "php-suppressions",
      "packages/a/x.php",
      "// @phpstan" + "-ignore-next-line",
    ],
    [
      "php-suppressions",
      "packages/a/x.php",
      "// @php-cs-fixer" + "-ignore all",
    ],
    [
      "shellcheck-disable",
      "packages/a/x.sh",
      "# shellcheck" + " disable=SC2034",
    ],
    [
      "hadolint-ignore",
      "packages/a/Dockerfile",
      "# hadolint" + " ignore=DL3008",
    ],
    [
      "hadolint-ignore",
      "ci/x.Dockerfile",
      "# hadolint" + " global ignore=DL3003",
    ],
    [
      "kube-linter-ignore",
      "packages/a/x.ts",
      '"ignore-check.kube' + '-linter.io/x": "y"',
    ],
    [
      "scanner-allow",
      "packages/a/x.ts",
      'const k = "a"; // gitleaks' + ":allow",
    ],
    ["scanner-allow", "packages/a/x.yaml", "x: 1 # no" + "semgrep"],
    ["shell-hygiene", "packages/a/x.sh", "rm -f x |" + "| true"],
    ["shell-hygiene", "packages/a/package.json", '"x": "y 2>' + '/dev/null"'],
    ["test-skips", "packages/a/x.test.ts", "it.sk" + "ip('x', () => {});"],
    ["test-skips", "packages/a/x.spec.ts", "test.fix" + "me('x', () => {});"],
    ["test-skips", "packages/a/x.test.ts", "x" + "it('x', () => {});"],
    ["test-skips", "packages/a/src/x.rs", "#[ign" + "ore]"],
    ["test-skips", "packages/a/x_test.go", "t.Sk" + "ip()"],
    ["test-skips", "packages/a/Tests/XTests.swift", "throw XCT" + "Skip()"],
    ["test-skips", "packages/a/tests/XTests.cs", "[Ign" + "ore]"],
    ["test-skips", "packages/a/src/test/java/XTest.java", "@Dis" + "abled"],
    ["test-skips", "packages/a/test_x.py", "@unittest." + "skip('x')"],
    [
      "test-skips",
      "packages/a/test/XTest.php",
      "$this->markTest" + "Skipped();",
    ],
    [
      "test-focus",
      "packages/a/x.test.ts",
      "describe.on" + "ly('x', () => {});",
    ],
    ["test-focus", "packages/a/x.test.ts", "f" + "it('x', () => {});"],
    [
      "placeholder-assertions",
      "packages/a/x.test.ts",
      "expect(x).toBe" + "Truthy();",
    ],
    [
      "test-first-party-mocks",
      "packages/a/x.test.ts",
      "vi.mo" + 'ck("#src/foo", () => ({}));',
    ],
    [
      "test-first-party-mocks",
      "packages/a/x.test.ts",
      "vi.doMo" + 'ck("./helper.ts", () => ({}));',
    ],
    [
      "test-first-party-mocks",
      "packages/a/x.test.ts",
      "mock.mod" + 'ule("@shepherdjerred/toolkit", () => ({}));',
    ],
    [
      "test-first-party-mocks",
      "packages/a/x.test.ts",
      "vi.mo" + 'ck(import("@scout-for-lol/data"), async () => ({}));',
    ],
    ["test-sleeps", "packages/a/x.test.ts", "await Bun.sl" + "eep(10);"],
    [
      "test-sleeps",
      "packages/a/x.test.ts",
      "await new Promise((r) => setTime" + "out(r, 10));",
    ],
    [
      "test-sleeps",
      "packages/a/src/test/java/XTest.java",
      "Thread.sl" + "eep(10);",
    ],
    [
      "test-sleeps",
      "packages/a/tests/x_test.rs",
      "tokio::time::sl" + "eep(d).await;",
    ],
    [
      "test-sleeps",
      "packages/a/x_test.go",
      "time.Sl" + "eep(time.Millisecond)",
    ],
    [
      "test-sleeps",
      "packages/a/Tests/XTests.swift",
      "try await Task.sl" + "eep(for: .milliseconds(10))",
    ],
    ["test-sleeps", "packages/a/tests/XTests.cs", "await Task.De" + "lay(10);"],
    ["test-sleeps", "packages/a/test_x.py", "time.sl" + "eep(0.1)"],
    ["test-sleeps", "packages/a/test/XTest.php", "usl" + "eep(1000);"],
    [
      "test-snapshot-only",
      "packages/a/x.test.ts",
      "expect(out).toMatch" + "Snapshot();",
    ],
    [
      "test-snapshot-only",
      "packages/a/x.test.ts",
      "expect(out).toMatchInline" + "Snapshot(`ok`);",
    ],
  ];

describe("every rule catches its seeded violation", () => {
  test.each(SEEDED)("%s in %s", (key, path, line) => {
    expect(countFile(path, `${line}\n`).get(key)).toBe(1);
  });

  test("every rule has a seeded violation", () => {
    const seeded = new Set(SEEDED.map(([key]) => key));
    expect(RULES.map((rule) => rule.key).filter((k) => !seeded.has(k))).toEqual(
      [],
    );
  });

  test("a seeded violation fails the ratchet at a zero baseline", () => {
    const counts = countFile("packages/a/x.go", "f() //no" + "lint\n");
    expect(
      judgeRule(
        "go-suppressions",
        new Map([["packages/a/x.go", counts.get("go-suppressions") ?? 0]]),
        {},
      ),
    ).toEqual([
      "go-suppressions found in unallowed file: packages/a/x.go (1 occurrences)",
    ]);
  });

  test("seeded test-quality violations fail at a zero baseline and pass when baselined", () => {
    const cases: readonly (readonly [
      key: string,
      path: string,
      content: string,
    ])[] = [
      [
        "test-first-party-mocks",
        "packages/a/x.test.ts",
        "vi.mo" + 'ck(\n  "#src/x",\n  () => ({}),\n);\n',
      ],
      ["test-sleeps", "packages/a/x.test.ts", "await Bun.sl" + "eep(25);\n"],
      [
        "test-sleeps",
        "packages/a/src/usage.rs",
        "fn prod() { tokio::time::sl" +
          "eep(d).await; }\n#[cfg(test)]\nmod tests {\n  fn t() { tokio::time::sl" +
          "eep(d).await; }\n}\n",
      ],
      [
        "test-snapshot-only",
        "packages/a/x.test.ts",
        "expect(result).toMatch" + "Snapshot();\n",
      ],
    ];
    for (const [key, path, content] of cases) {
      const count = countFile(path, content).get(key) ?? 0;
      expect(count).toBe(1);
      expect(judgeRule(key, new Map([[path, count]]), {})).toEqual([
        `${key} found in unallowed file: ${path} (1 occurrences)`,
      ]);
      expect(judgeRule(key, new Map([[path, count]]), { [path]: 1 })).toEqual(
        [],
      );
    }
  });
});

describe("matching stays specific", () => {
  test.each([
    ["an ordinary fit() outside tests", "packages/a/src/view.ts", "fit();"],
    [
      "SwiftUI .disabled() outside tests",
      "packages/a/Sources/View.swift",
      "Button().disabled(true)",
    ],
    [
      "a conditional skip",
      "packages/a/x.test.ts",
      "it.skipIf(ci)('x', () => {});",
    ],
    [
      "a conditional Python skip",
      "packages/a/test_x.py",
      "@unittest.skipUnless(root, 'x')",
    ],
    [
      "a directive spelled inside a string",
      "packages/a/gen.ts",
      'const h = "// @ts' + String.raw`-nocheck\n";`,
    ],
    [
      "a rule name",
      "packages/a/config.ts",
      '"no-abusive-eslint' + '-disable",',
    ],
    [
      "a compile-time type test",
      "packages/a/x.test-d.ts",
      "// @ts" + "-expect-error",
    ],
    [
      "prose about a pattern",
      "packages/a/README.md",
      "never use `|" + "| true`",
    ],
    [
      "a third-party module mock",
      "packages/a/x.test.ts",
      "vi.mo" + 'ck("node:fs/promises", () => ({}));',
    ],
    [
      "a sleep outside tests",
      "packages/a/src/wait.ts",
      "await Bun.sl" + "eep(10);",
    ],
    [
      "a setTimeout wait driven by fake timers",
      "packages/a/x.test.ts",
      "vi.useFakeTimers();\nawait new Promise((r) => setTime" + "out(r, 10));",
    ],
    [
      "a setTimeout wait when toFake includes setTimeout",
      "packages/a/x.test.ts",
      'vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });\nsetTime' +
        "out(resolve, 10);",
    ],
    [
      "a Rust sleep outside #[cfg(test)]",
      "packages/a/src/usage.rs",
      "#[cfg(test)]\nmod tests;\nfn prod() { tokio::time::sl" +
        "eep(d).await; }",
    ],
    [
      "a test file mixing snapshot and non-snapshot assertions",
      "packages/a/x.test.ts",
      "expect(a).toBe(1);\nexpect(b).toMatch" + "Snapshot();",
    ],
  ])("ignores %s", (_name, path, line) => {
    expect([...countFile(path, `${line}\n`).keys()]).toEqual([]);
  });

  test("still counts Bun.sleep and Date-only fake timers as real sleeps", () => {
    expect(
      countFile(
        "packages/a/x.test.ts",
        "vi.useFakeTimers();\nawait Bun.sl" + "eep(10);\n",
      ).get("test-sleeps"),
    ).toBe(1);
    expect(
      countFile(
        "packages/a/x.test.ts",
        'vi.useFakeTimers({ toFake: ["Date"] });\nawait new Promise((r) => setTime' +
          "out(r, 10));\n",
      ).get("test-sleeps"),
    ).toBe(1);
  });
});

describe("the file universe", () => {
  test("is git ls-files: hand-written code under dist/ and archive/ is in scope", () => {
    expect(
      isInScope("packages/the-storm/plugin/dist/src/main/java/A.java"),
    ).toBe(true);
    expect(
      isInScope("packages/media/src/client/native-recovery/archive/a.ts"),
    ).toBe(true);
    expect(isInScope("typings/x.d.ts")).toBe(true);
    expect(isInScope("ci/ci-image/Dockerfile")).toBe(true);
    expect(isInScope("package.json")).toBe(true);
  });

  test("leaves out generated code, the vendored fork and the sandbox", () => {
    expect(
      isInScope("packages/homelab/src/cdk8s/generated/imports/k8s.ts"),
    ).toBe(false);
    expect(isInScope("packages/discord-video-stream/src/utils.ts")).toBe(false);
    expect(isInScope("sandbox/archive/x/main.js")).toBe(false);
  });

  test("reads only regular files from the staged listing", () => {
    const listing = [
      "100644 aaa 0\tpackages/a/x.ts",
      "100755 bbb 0\tpackages/a/run",
      "120000 ccc 0\tCLAUDE.md",
      "160000 ddd 0\tvendor/sub",
    ].join("\0");
    expect(parseStagedListing(`${listing}\0`)).toEqual([
      "packages/a/x.ts",
      "packages/a/run",
    ]);
  });

  test("assigns languages by name, Dockerfile spelling, chezmoi suffix and shebang", () => {
    expect(languageOf("packages/a/Dockerfile.dev", "")).toBe("dockerfile");
    expect(
      languageOf("packages/a/dot_bashrc.tmpl", "#!/usr/bin/env bash\n"),
    ).toBe("shell");
    expect(
      languageOf("packages/a/executable_cal", "#!/usr/bin/env python3\n"),
    ).toBe("python");
    expect(languageOf("packages/a/LICENSE", "MIT\n")).toBeUndefined();
  });

  test.each([
    ["packages/a/page.astro", "typescript"],
    ["packages/a/tool.mjs", "typescript"],
    ["packages/a/Build.kts", "java"],
    ["packages/a/docs.mdx", "markdown"],
    ["packages/a/main.tf", "hcl"],
    ["packages/a/.terraform.lock.hcl", "hcl"],
    ["packages/a/tray.pyw", "python"],
    ["packages/a/dot_zshenv", "shell"],
    ["packages/a/config.fish", undefined],
    ["packages/a/App.csproj", undefined],
    ["packages/a/Dockerfile.dockerignore", undefined],
  ])("reads %s through its file type as %s", (path, expected) => {
    expect(languageOf(path, "")).toBe(expected);
  });

  test("leaves a fish shebang unread", () => {
    expect(
      languageOf("packages/a/run", "#!/usr/bin/env fish\n"),
    ).toBeUndefined();
  });

  test("counts across files and skips binary content", async () => {
    const files = new Map([
      ["packages/a/x.sh", "a |" + "| true\nb |" + "| true\n"],
      ["packages/a/blob", "#!/bin/sh\0|" + "| true\n"],
      ["sandbox/x.sh", "a |" + "| true\n"],
    ]);
    const counts = await countFiles(
      [...files.keys()],
      async (p) => files.get(p) ?? "",
    );
    expect(Object.fromEntries(counts.get("shell-hygiene") ?? [])).toEqual({
      "packages/a/x.sh": 2,
    });
  });

  test("flags stale exclusions and banned suppression files", () => {
    expect(staleExclusions([])).toEqual(EXCLUDED_PATH_PREFIXES);
    expect(
      suppressionFiles([
        "packages/a/oxlint-suppressions.json",
        "packages/a/x.json",
      ]),
    ).toEqual(["packages/a/oxlint-suppressions.json"]);
  });
});

describe("judging against the baseline", () => {
  const current = new Map([
    ["a.ts", 2],
    ["b.ts", 1],
  ]);

  test("fails growth, new files and slack both ways", () => {
    expect(judgeRule("k", current, { "a.ts": 1, "c.ts": 1 })).toEqual([
      "k count increased in a.ts (2 > 1 allowed)",
      "k found in unallowed file: b.ts (1 occurrences)",
      "c.ts has 0 k matches but 1 allowed — tighten to 0 (remove the entry)",
    ]);
  });

  test("judges only the given files for a staged change", () => {
    expect(judgeRule("k", current, { "a.ts": 2 }, new Set(["a.ts"]))).toEqual(
      [],
    );
  });

  test("requires exactly one baseline entry per rule", () => {
    expect(() => parseBaseline('{"k": {}}')).toThrow(
      /exactly one entry per rule/u,
    );
  });
});
