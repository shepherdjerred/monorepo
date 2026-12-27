/**
 * What the quality ratchet counts: every way of silencing a check, plus
 * skipped and focused tests.
 *
 * Each rule counts matching lines per file. A rule has one matcher per
 * language, because the same idea (a lint suppression, a skipped test) is
 * spelled differently in each. Which files are read, and as what language, is
 * in `quality-ratchet-files.ts`.
 */

import type { Language } from "./quality-ratchet-files.ts";

export type Matcher = {
  languages: readonly Language[];
  pattern: RegExp;
  /** Restrict the matcher to test files (by the conventions of `isTestPath`). */
  testsOnly?: boolean;
  /** Paths the matcher deliberately does not apply to. */
  excludePath?: RegExp;
  /**
   * Custom whole-file counter for patterns that span lines or depend on
   * file-level structure; when omitted, matching lines are counted.
   */
  count?: (text: string) => number;
};

export type Rule = {
  key: string;
  matchers: readonly Matcher[];
};

const CODE: readonly Language[] = [
  "csharp",
  "go",
  "java",
  "php",
  "powershell",
  "python",
  "rust",
  "shell",
  "swift",
  "typescript",
];
const TEXT: readonly Language[] = [
  ...CODE,
  "css",
  "dockerfile",
  "hcl",
  "html",
  "json",
  "lua",
  "markdown",
  "sql",
  "toml",
  "yaml",
];

const FIRST_PARTY_MOCK_PATTERN =
  /\b(?:vi\.(?:mock|doMock)|mock\.module)\(\s*(?:import\(\s*)?["'`](?:#|\.\.?\/|@shepherdjerred\/|@scout-for-lol\/)/u;
const FIRST_PARTY_MOCK_GLOBAL = new RegExp(
  FIRST_PARTY_MOCK_PATTERN.source,
  "gu",
);

const SNAPSHOT_MATCHER_PATTERN = /\.toMatch(?:Inline|File)?Snapshot\s*\(/u;
const SNAPSHOT_MATCHER_GLOBAL = new RegExp(
  SNAPSHOT_MATCHER_PATTERN.source,
  "gu",
);
const EXPECT_CALL_GLOBAL = /\bexpect\s*\(/gu;
const OTHER_ASSERTION_PATTERN = /\b(?:expectTypeOf|assert)\s*[.(]/u;

function countSnapshotOnlyFile(text: string): number {
  const snapshots = [...text.matchAll(SNAPSHOT_MATCHER_GLOBAL)].length;
  if (snapshots === 0) return 0;
  const expects = [...text.matchAll(EXPECT_CALL_GLOBAL)].length;
  return expects === snapshots && !OTHER_ASSERTION_PATTERN.test(text) ? 1 : 0;
}

export const RULES: readonly Rule[] = [
  {
    key: "eslint-disable",
    matchers: [
      {
        languages: ["typescript"],
        pattern: /(?:^|[\s{])(?:\/\/|\/\*|<!--)\s*(?:eslint|oxlint)-disable/u,
      },
    ],
  },
  {
    // `.test-d.ts` files are compile-time type tests: `@ts-expect-error` is the assertion.
    key: "ts-suppressions",
    matchers: [
      {
        languages: ["typescript"],
        pattern:
          /(?:^|[\s{])(?:\/\/|\/\*)\s*@ts-(?:expect-error|ignore|nocheck)/u,
        excludePath: /\.test-d\.ts$/u,
      },
    ],
  },
  {
    key: "prettier-ignore",
    matchers: [
      {
        languages: ["typescript", "css", "json", "markdown", "yaml", "html"],
        pattern: /^\s*(?:\/\/|\/\*|#|<!--|\{\/\*)\s*(?:prettier|oxfmt)-ignore/u,
      },
    ],
  },
  {
    // Lint switches that drop a check outright, in the other linters.
    key: "linter-disable",
    matchers: [
      {
        languages: ["typescript", "css"],
        pattern:
          /(?:biome-ignore|deno-lint-ignore|stylelint-disable|jscpd:ignore)/u,
      },
      {
        languages: ["markdown"],
        pattern:
          /(?:<!--|\{\/\*)\s*markdownlint-(?:disable|capture|configure-file)/u,
      },
      { languages: ["yaml"], pattern: /#\s*yamllint\s+disable/u },
      { languages: ["sql"], pattern: /--\s*squawk-ignore/u },
      { languages: ["lua"], pattern: /--\s*stylua:\s*ignore/u },
      {
        languages: ["hcl"],
        pattern: /(?:tflint-ignore|tfsec:ignore|trivy:ignore|checkov:skip)/u,
      },
    ],
  },
  {
    key: "coverage-ignore",
    matchers: [
      {
        languages: ["typescript"],
        pattern: /(?:\/\/|\/\*)\s*(?:v8|c8|istanbul)\s+ignore/u,
      },
      { languages: ["python"], pattern: /#\s*pragma:\s*no\s*cover/u },
      { languages: ["rust"], pattern: /#!?\[coverage\(off\)\]/u },
    ],
  },
  {
    key: "rust-allow",
    matchers: [
      {
        languages: ["rust"],
        pattern: /#!?\[(?:allow\(|cfg_attr\([^\]]*\ballow\(|rustfmt::skip)/u,
      },
    ],
  },
  {
    // `#[expect]` must carry a reason and fails once it no longer fires, so
    // this count can only fall; it may not grow either.
    key: "rust-expect",
    matchers: [
      {
        languages: ["rust"],
        pattern: /#!?\[(?:expect\(|cfg_attr\([^\]]*\bexpect\()/u,
      },
    ],
  },
  {
    key: "java-suppressions",
    matchers: [
      {
        languages: ["java"],
        pattern:
          /@SuppressWarnings\b|@SuppressFBWarnings\b|\bNOPMD\b|CHECKSTYLE:\s*OFF|\bcastToNonNull\(|spotless:off|@(?:file:)?Suppress\(/iu,
      },
    ],
  },
  {
    // NullAway's RequireExplicitNullMarking makes every package declare
    // @NullMarked or @NullUnmarked; each @NullUnmarked package-info is a
    // package NullAway does not check yet, so this count may only fall.
    key: "java-null-unmarked",
    matchers: [
      { languages: ["java"], pattern: /@(?:[\w.]+\.)?NullUnmarked\b/u },
    ],
  },
  {
    key: "swift-suppressions",
    matchers: [
      {
        languages: ["swift"],
        pattern: /swiftlint:disable|swift-format-ignore/u,
      },
    ],
  },
  {
    key: "csharp-suppressions",
    matchers: [
      {
        languages: ["csharp"],
        pattern:
          /#pragma\s+warning\s+disable|SuppressMessage|#nullable\s+(?:disable|restore)|csharpier-ignore|Stryker\s+disable|ExcludeFromCodeCoverage/u,
      },
      { languages: ["powershell"], pattern: /SuppressMessage/u },
    ],
  },
  {
    key: "python-suppressions",
    matchers: [
      {
        languages: ["python"],
        pattern:
          /#\s*(?:noqa\b|type:\s*ignore|pyright:\s*(?:ignore|basic|standard|off|\w+\s*=)|ruff:\s*(?:noqa|ignore|disable|file-ignore|isort)|flake8:\s*noqa|isort:\s*(?:skip|off)|fmt:\s*(?:off|skip)|yapf:\s*disable)/u,
      },
    ],
  },
  {
    key: "go-suppressions",
    matchers: [
      {
        languages: ["go"],
        pattern:
          /\/\/\s*nolint\b|#nosec\b|\/\/\s*(?:gosec:disable|lint:ignore|exhaustive:ignore|exhaustruct:ignore)/u,
      },
    ],
  },
  {
    key: "php-suppressions",
    matchers: [
      {
        languages: ["php"],
        pattern:
          /@phpstan-ignore|@php-cs-fixer-ignore|@psalm-suppress|phpcs:(?:ignore|disable)|@phpcsSuppress|@noinspection|@codingStandardsIgnore/u,
      },
    ],
  },
  {
    key: "shellcheck-disable",
    matchers: [
      {
        languages: ["shell", "dockerfile"],
        pattern: /#\s*shellcheck\s+disable=/u,
      },
    ],
  },
  {
    key: "hadolint-ignore",
    matchers: [
      {
        languages: ["dockerfile"],
        pattern: /#\s*hadolint\s+(?:global\s+)?ignore=/u,
      },
    ],
  },
  {
    // Annotations that switch a kube-linter check off for one workload.
    key: "kube-linter-ignore",
    matchers: [
      {
        languages: ["typescript", "yaml", "json"],
        pattern: /ignore-check\.kube-linter\.io/u,
      },
    ],
  },
  {
    key: "scanner-allow",
    matchers: [{ languages: TEXT, pattern: /gitleaks:allow|\bnosemgrep\b/u }],
  },
  {
    // Shell that swallows failures or leaks credentials, in scripts and in
    // the shell strings TypeScript and Dockerfiles embed.
    key: "shell-hygiene",
    matchers: [
      {
        languages: [
          "shell",
          "dockerfile",
          "typescript",
          "yaml",
          "json",
          "toml",
        ],
        pattern:
          /\|\| true|2>\/dev\/null|\|\| bun install|x-access-token|git add -A|--no-exit-code/u,
      },
    ],
  },
  {
    // Unconditional skips, todos and expected failures. A conditional
    // `skipIf(expr)` or `runIf` is fine and deliberately not matched.
    key: "test-skips",
    matchers: [
      {
        languages: ["typescript"],
        pattern:
          /\b(?:test|describe|it|suite|bench)(?:\.describe)?\.(?:skip|todo|fixme)(?:\(|\.each)/u,
      },
      {
        languages: ["typescript"],
        pattern: /(?:^|[^\w.])(?:xit|xtest|xdescribe)\(/u,
        testsOnly: true,
      },
      { languages: ["rust"], pattern: /#\[ignore\b/u },
      { languages: ["go"], pattern: /\.Skip(?:Now|f)?\(/u, testsOnly: true },
      {
        languages: ["swift"],
        pattern:
          /XCTSkip\(|\.disabled\(|withKnownIssue\s*[({]|XCTExpectFailure\(/u,
        testsOnly: true,
      },
      {
        languages: ["csharp"],
        pattern: /\[Ignore\b|Assert\.Inconclusive|\bSkip\s*=\s*"/u,
      },
      { languages: ["java"], pattern: /@Disabled\b|@Ignore\b/u },
      {
        languages: ["python"],
        pattern:
          /@(?:unittest\.)?skip\b|\.skipTest\(|pytest\.mark\.(?:skip|xfail)\b|pytest\.(?:skip|xfail)\(/u,
      },
      { languages: ["php"], pattern: /markTestSkipped|markTestIncomplete/u },
    ],
  },
  {
    key: "test-focus",
    matchers: [
      {
        languages: ["typescript"],
        pattern:
          /\b(?:test|describe|it|suite|bench)(?:\.describe)?\.only(?:\(|\.each)/u,
      },
      {
        // Jasmine-style focus; outside tests `fit(` is an ordinary name.
        languages: ["typescript"],
        pattern: /(?:^|[^\w.])(?:fit|fdescribe|ftest)\(/u,
        testsOnly: true,
      },
    ],
  },
  {
    // Assertions that assert nothing specific. Prefer toBe/toEqual/
    // toBeDefined/toBeNull with a real expected value.
    key: "placeholder-assertions",
    matchers: [
      {
        languages: ["typescript"],
        pattern: /expect\(true\)\.toBe\(true\)|toBeTruthy\(\)|toBeFalsy\(\)/u,
      },
    ],
  },
  {
    // Module mocks of first-party code hide real contracts; prefer injected
    // ports or fakes. Counts calls, including multi-line formatted calls.
    key: "test-first-party-mocks",
    matchers: [
      {
        languages: ["typescript"],
        pattern: FIRST_PARTY_MOCK_PATTERN,
        testsOnly: true,
        count: (text) => [...text.matchAll(FIRST_PARTY_MOCK_GLOBAL)].length,
      },
    ],
  },
  {
    // Real sleeps make tests slow and timing-sensitive; prefer fake timers,
    // explicit synchronization or injected clocks.
    key: "test-sleeps",
    matchers: [
      {
        languages: ["typescript"],
        pattern:
          /\bBun\.sleep\s*\(|\bnew\s+Promise\b[^\n]+\bsetTimeout\b|\bsetTimeout\s*\(\s*resolve\b/u,
        testsOnly: true,
      },
      {
        languages: ["java"],
        pattern: /\bThread\.sleep\s*\(|\bTimeUnit\.\w+\.sleep\s*\(/u,
        testsOnly: true,
      },
      {
        languages: ["rust"],
        pattern: /\b(?:std::)?thread::sleep\s*\(|\btokio::time::sleep\s*\(/u,
        testsOnly: true,
      },
      {
        languages: ["go"],
        pattern: /\btime\.Sleep\s*\(/u,
        testsOnly: true,
      },
      {
        languages: ["swift"],
        pattern: /\bTask\.sleep\s*\(|\bThread\.sleep\s*\(/u,
        testsOnly: true,
      },
      {
        languages: ["csharp"],
        pattern: /\bTask\.Delay\s*\(|\bThread\.Sleep\s*\(/u,
        testsOnly: true,
      },
      {
        languages: ["python"],
        pattern: /\btime\.sleep\s*\(|\basyncio\.sleep\s*\(/u,
        testsOnly: true,
      },
      {
        languages: ["php"],
        pattern: /\b(?:u?sleep|time_nanosleep)\s*\(/u,
        testsOnly: true,
      },
    ],
  },
  {
    // Test files whose only assertions are snapshot matchers; pair snapshots
    // with targeted assertions on the behavior that matters.
    key: "test-snapshot-only",
    matchers: [
      {
        languages: ["typescript"],
        pattern: SNAPSHOT_MATCHER_PATTERN,
        testsOnly: true,
        count: countSnapshotOnlyFile,
      },
    ],
  },
];

/** Every language some rule reads; files of any other language are never opened. */
export const READ_LANGUAGES: ReadonlySet<Language> = new Set(
  RULES.flatMap((rule) => rule.matchers.flatMap((m) => m.languages)),
);
