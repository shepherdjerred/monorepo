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
  count?: (text: string, isTest: boolean) => number;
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

function rule(
  key: string,
  languages: readonly Language[],
  pattern: RegExp,
  extra?: Omit<Matcher, "languages" | "pattern">,
): Rule {
  return { key, matchers: [{ languages, pattern, ...extra }] };
}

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

const BUN_SLEEP_PATTERN = /\bBun\.sleep\s*\(/u;
const SET_TIMEOUT_SLEEP_PATTERN =
  /\bnew\s+Promise\b[^\n]+\bsetTimeout\b|\bsetTimeout\s*\(\s*resolve\b/u;
const TS_SLEEP_PATTERN = new RegExp(
  `${BUN_SLEEP_PATTERN.source}|${SET_TIMEOUT_SLEEP_PATTERN.source}`,
  "u",
);
const USE_FAKE_TIMERS_GLOBAL = /\buseFakeTimers\s*\(([^)]*)\)/gu;

function usesFakeSetTimeout(text: string): boolean {
  for (const match of text.matchAll(USE_FAKE_TIMERS_GLOBAL)) {
    const args = match[1] ?? "";
    if (!/\btoFake\s*:/u.test(args) || /["'`]setTimeout["'`]/u.test(args)) {
      return true;
    }
  }
  return false;
}

function countTsTestSleeps(text: string): number {
  const pattern = usesFakeSetTimeout(text)
    ? BUN_SLEEP_PATTERN
    : TS_SLEEP_PATTERN;
  return text.split("\n").filter((line) => pattern.test(line)).length;
}

const RUST_SLEEP_PATTERN =
  /\b(?:std::)?thread::sleep\s*\(|\btokio::time::sleep\s*\(/u;
const RUST_CFG_TEST_PATTERN = /#\[\s*cfg\s*\(\s*test\s*\)\s*\]/u;

function stripRustStringsAndLineComment(line: string): string {
  return line
    .replaceAll(/"(?:\\.|[^"\\])*"/gu, "")
    .replaceAll(/'(?:\\.|[^'\\])'/gu, "")
    .replace(/\/\/.*$/u, "");
}

type RustTestState = { depth: number; pending: boolean };

function advanceRustTestState(
  state: RustTestState,
  code: string,
  open: number,
  close: number,
): RustTestState {
  if (state.depth > 0) {
    return { depth: Math.max(0, state.depth + open - close), pending: false };
  }
  const pending = state.pending || RUST_CFG_TEST_PATTERN.test(code);
  if (!pending) return { depth: 0, pending: false };
  if (open > 0) return { depth: Math.max(0, open - close), pending: false };
  return { depth: 0, pending: !code.includes(";") };
}

function countRustTestSleeps(text: string, isTest: boolean): number {
  const lines = text.split("\n");
  if (isTest) {
    return lines.filter((line) => RUST_SLEEP_PATTERN.test(line)).length;
  }
  if (!RUST_CFG_TEST_PATTERN.test(text)) return 0;

  let count = 0;
  let state: RustTestState = { depth: 0, pending: false };
  for (const line of lines) {
    const code = stripRustStringsAndLineComment(line);
    const open = (code.match(/\{/gu) ?? []).length;
    const close = (code.match(/\}/gu) ?? []).length;
    const entering =
      (state.pending || RUST_CFG_TEST_PATTERN.test(code)) && open > 0;
    if ((entering || state.depth > 0) && RUST_SLEEP_PATTERN.test(line)) {
      count += 1;
    }
    state = advanceRustTestState(state, code, open, close);
  }
  return count;
}

export const RULES: readonly Rule[] = [
  rule(
    "eslint-disable",
    ["typescript"],
    /(?:^|[\s{])(?:\/\/|\/\*|<!--)\s*(?:eslint|oxlint)-disable/u,
  ),
  // `.test-d.ts` files are compile-time type tests: `@ts-expect-error` is the assertion.
  rule(
    "ts-suppressions",
    ["typescript"],
    /(?:^|[\s{])(?:\/\/|\/\*)\s*@ts-(?:expect-error|ignore|nocheck)/u,
    { excludePath: /\.test-d\.ts$/u },
  ),
  rule(
    "prettier-ignore",
    ["typescript", "css", "json", "markdown", "yaml", "html"],
    /^\s*(?:\/\/|\/\*|#|<!--|\{\/\*)\s*(?:prettier|oxfmt)-ignore/u,
  ),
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
  rule(
    "rust-allow",
    ["rust"],
    /#!?\[(?:allow\(|cfg_attr\([^\]]*\ballow\(|rustfmt::skip)/u,
  ),
  // `#[expect]` must carry a reason and fails once it no longer fires, so
  // this count can only fall; it may not grow either.
  rule(
    "rust-expect",
    ["rust"],
    /#!?\[(?:expect\(|cfg_attr\([^\]]*\bexpect\()/u,
  ),
  rule(
    "java-suppressions",
    ["java"],
    /@SuppressWarnings\b|@SuppressFBWarnings\b|\bNOPMD\b|CHECKSTYLE:\s*OFF|\bcastToNonNull\(|spotless:off|@(?:file:)?Suppress\(/iu,
  ),
  // NullAway's RequireExplicitNullMarking makes every package declare
  // @NullMarked or @NullUnmarked; each @NullUnmarked package-info is a
  // package NullAway does not check yet, so this count may only fall.
  rule("java-null-unmarked", ["java"], /@(?:[\w.]+\.)?NullUnmarked\b/u),
  rule(
    "swift-suppressions",
    ["swift"],
    /swiftlint:disable|swift-format-ignore/u,
  ),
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
  rule(
    "python-suppressions",
    ["python"],
    /#\s*(?:noqa\b|type:\s*ignore|pyright:\s*(?:ignore|basic|standard|off|\w+\s*=)|ruff:\s*(?:noqa|ignore|disable|file-ignore|isort)|flake8:\s*noqa|isort:\s*(?:skip|off)|fmt:\s*(?:off|skip)|yapf:\s*disable)/u,
  ),
  rule(
    "go-suppressions",
    ["go"],
    /\/\/\s*nolint\b|#nosec\b|\/\/\s*(?:gosec:disable|lint:ignore|exhaustive:ignore|exhaustruct:ignore)/u,
  ),
  rule(
    "php-suppressions",
    ["php"],
    /@phpstan-ignore|@php-cs-fixer-ignore|@psalm-suppress|phpcs:(?:ignore|disable)|@phpcsSuppress|@noinspection|@codingStandardsIgnore/u,
  ),
  rule(
    "shellcheck-disable",
    ["shell", "dockerfile"],
    /#\s*shellcheck\s+disable=/u,
  ),
  rule(
    "hadolint-ignore",
    ["dockerfile"],
    /#\s*hadolint\s+(?:global\s+)?ignore=/u,
  ),
  // Annotations that switch a kube-linter check off for one workload.
  rule(
    "kube-linter-ignore",
    ["typescript", "yaml", "json"],
    /ignore-check\.kube-linter\.io/u,
  ),
  rule("scanner-allow", TEXT, /gitleaks:allow|\bnosemgrep\b/u),
  // Shell that swallows failures or leaks credentials, in scripts and in
  // the shell strings TypeScript and Dockerfiles embed.
  rule(
    "shell-hygiene",
    ["shell", "dockerfile", "typescript", "yaml", "json", "toml"],
    /\|\| true|2>\/dev\/null|\|\| bun install|x-access-token|git add -A|--no-exit-code/u,
  ),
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
  // Assertions that assert nothing specific. Prefer toBe/toEqual/
  // toBeDefined/toBeNull with a real expected value.
  rule(
    "placeholder-assertions",
    ["typescript"],
    /expect\(true\)\.toBe\(true\)|toBeTruthy\(\)|toBeFalsy\(\)/u,
  ),
  // Module mocks of first-party code hide real contracts; prefer injected
  // ports or fakes. Counts calls, including multi-line formatted calls.
  rule("test-first-party-mocks", ["typescript"], FIRST_PARTY_MOCK_PATTERN, {
    testsOnly: true,
    count: (text) => [...text.matchAll(FIRST_PARTY_MOCK_GLOBAL)].length,
  }),
  {
    // Real sleeps make tests slow and timing-sensitive; prefer fake timers,
    // explicit synchronization or injected clocks.
    key: "test-sleeps",
    matchers: [
      {
        languages: ["typescript"],
        pattern: TS_SLEEP_PATTERN,
        testsOnly: true,
        count: countTsTestSleeps,
      },
      {
        languages: ["java"],
        pattern: /\bThread\.sleep\s*\(|\bTimeUnit\.\w+\.sleep\s*\(/u,
        testsOnly: true,
      },
      {
        languages: ["rust"],
        pattern: RUST_SLEEP_PATTERN,
        count: countRustTestSleeps,
      },
      { languages: ["go"], pattern: /\btime\.Sleep\s*\(/u, testsOnly: true },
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
  // Test files whose only assertions are snapshot matchers; pair snapshots
  // with targeted assertions on the behavior that matters.
  rule("test-snapshot-only", ["typescript"], SNAPSHOT_MATCHER_PATTERN, {
    testsOnly: true,
    count: countSnapshotOnlyFile,
  }),
];

/** Every language some rule reads; files of any other language are never opened. */
export const READ_LANGUAGES: ReadonlySet<Language> = new Set(
  RULES.flatMap((r) => r.matchers.flatMap((m) => m.languages)),
);
