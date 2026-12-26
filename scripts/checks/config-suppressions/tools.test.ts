import { describe, expect, test } from "vitest";
import {
  cargo,
  editorconfig,
  msbuild,
  pmd,
  pyproject,
  pyright,
  ruff,
} from "./build-tools.ts";
import {
  LEGACY_REASON,
  judgeSnapshot,
  legacyFailures,
  type Recorded,
  type Snapshot,
} from "./judge.ts";
import {
  gitleaks,
  jscpd,
  knip,
  languageCoverage,
  markdownlint,
  oxfmt,
  shellcheckrc,
  trivyignore,
} from "./repo-tools.ts";
import {
  commandFlags,
  complianceExemptions,
  lintScripts,
  toolWrappers,
} from "./script-tools.ts";
import type { Collector } from "./tool-collector.ts";
import { COLLECTORS, collectorFor } from "./tools.ts";
import {
  golangci,
  hadolint,
  kubeLinter,
  phpstan,
  swiftlint,
  swiftlintBaseline,
} from "./yaml-tools.ts";

/**
 * One fixture per collector: `base` and its exact entries, and `seeded`,
 * the same config with one more relaxation (`added`).
 */
type Case = {
  collector: Collector;
  path: string;
  base: string;
  entries: string[];
  seeded: string;
  added: string;
};

const SWIFT_VIOLATION = {
  violation: {
    ruleIdentifier: "discouraged_optional_collection",
    location: { file: "Sources/A.swift", line: 1 },
  },
};

const CASES: Case[] = [
  {
    collector: hadolint,
    path: ".hadolint.yaml",
    base: "ignored:\n  - DL3003\noverride:\n  error:\n    - DL3007\n",
    entries: ["ignored DL3003"],
    seeded: "ignored:\n  - DL3003\noverride:\n  info:\n    - DL3008\n",
    added: "override info DL3008",
  },
  {
    collector: kubeLinter,
    path: "packages/homelab/.kube-linter.yaml",
    base: "checks:\n  addAllBuiltIn: true\n  exclude:\n    - latest-tag\n",
    entries: ["exclude latest-tag"],
    seeded: "checks:\n  exclude:\n    - latest-tag\n",
    added: "builtin-checks default-only",
  },
  {
    collector: golangci,
    path: "packages/p/.golangci.yml",
    base: [
      "linters:",
      "  exclusions:",
      "    presets: [comments]",
      "    rules:",
      String.raw`      - path: _test\.go$`,
      "        text: hugeParam",
      "        linters: [gocritic, gosec]",
      "  settings:",
      "    gosec:",
      "      excludes: [G104]",
      "formatters:",
      "  exclusions:",
      "    paths: [gen/]",
      "",
    ].join("\n"),
    entries: [
      String.raw`exclusion gocritic path=_test\.go$ text=hugeParam`,
      String.raw`exclusion gosec path=_test\.go$ text=hugeParam`,
      "exclusion-preset comments",
      "formatter-exclusion-path gen/",
      "setting gosec.excludes G104",
    ],
    seeded: "linters:\n  disable: [errcheck]\n",
    added: "disable errcheck",
  },
  {
    collector: swiftlint,
    path: "packages/p/.swiftlint.yml",
    base: "strict: true\ndisabled_rules: [trailing_comma]\nexcluded: [.build]\nbaseline: b.json\n",
    entries: ["baseline b.json", "disabled trailing_comma", "excluded .build"],
    seeded: "only_rules: [force_try]\n",
    added: "only_rules",
  },
  {
    collector: swiftlintBaseline,
    path: "packages/p/.swiftlint-baseline.json",
    base: JSON.stringify([SWIFT_VIOLATION]),
    entries: ["violation discouraged_optional_collection @ Sources/A.swift x1"],
    seeded: JSON.stringify([SWIFT_VIOLATION, SWIFT_VIOLATION]),
    added: "violation discouraged_optional_collection @ Sources/A.swift x2",
  },
  {
    collector: editorconfig,
    path: "packages/p/.editorconfig",
    base: [
      "root = true",
      "[*.cs]",
      "# warnings fail the build",
      "dotnet_diagnostic.IDE0005.severity = warning",
      "[tests/**/*.cs]",
      "dotnet_diagnostic.CA2007.severity = none",
      "[**/Gen.cs]",
      "generated_code = true",
      "",
    ].join("\n"),
    entries: [
      "generated-code @ **/Gen.cs",
      "severity CA2007 none @ tests/**/*.cs",
    ],
    seeded:
      "[*.cs]\ndotnet_analyzer_diagnostic.category-Style.severity = silent\n",
    added: "severity category-Style silent @ *.cs",
  },
  {
    collector: msbuild,
    path: "packages/p/App.csproj",
    base: "<Project><PropertyGroup><TreatWarningsAsErrors>true</TreatWarningsAsErrors><NoWarn>$(NoWarn);CS1591</NoWarn></PropertyGroup></Project>",
    entries: ["NoWarn CS1591"],
    seeded:
      "<Project><PropertyGroup Condition=\"'$(X)' == ''\"><EnableNETAnalyzers>false</EnableNETAnalyzers></PropertyGroup></Project>",
    added: "EnableNETAnalyzers false",
  },
  {
    collector: pmd,
    path: "packages/p/config/pmd/ruleset.xml",
    base: [
      '<ruleset name="r">',
      "  <exclude-pattern>.*/generated/.*</exclude-pattern>",
      '  <rule ref="category/java/design.xml"><exclude name="GodClass"/></rule>',
      "</ruleset>",
    ].join("\n"),
    entries: [
      "exclude GodClass from category/java/design.xml",
      "exclude-pattern .*/generated/.*",
    ],
    seeded:
      '<ruleset name="r"><rule ref="category/java/design.xml/NPathComplexity"><properties><property name="violationSuppressRegex" value="x"/></properties></rule></ruleset>',
    added: "violationSuppressRegex NPathComplexity sha256:2d711642b726",
  },
  {
    collector: cargo,
    path: "packages/p/Cargo.toml",
    base: '[lints.clippy]\nall = { level = "deny", priority = -1 }\n',
    entries: [],
    seeded: '[workspace.lints.clippy]\nunwrap_used = { level = "allow" }\n',
    added: "workspace allow clippy::unwrap_used",
  },
  {
    collector: ruff,
    path: "ruff.toml",
    base: [
      'exclude = ["sandbox"]',
      "[format]",
      'exclude = ["*.md"]',
      "[lint.per-file-ignores]",
      '"a.py" = ["E501"]',
      "",
    ].join("\n"),
    entries: [
      "exclude sandbox",
      "format-exclude *.md",
      "per-file-ignore E501 @ a.py",
    ],
    seeded: '[lint]\nextend-ignore = ["B008"]\n',
    added: "ignore B008",
  },
  {
    collector: pyright,
    path: "pyrightconfig.json",
    base: '{\n  // strict\n  "typeCheckingMode": "strict",\n  "exclude": ["sandbox"],\n  "reportUnknownMemberType": false,\n  "reportUnnecessaryTypeIgnoreComment": "error"\n}',
    entries: ["exclude sandbox", "reportUnknownMemberType false"],
    seeded: '{ "reportMissingImports": "warning" }',
    added: "reportMissingImports warning",
  },
  {
    collector: pyproject,
    path: "packages/p/pyproject.toml",
    base: '[project]\nname = "p"\n[tool.ruff]\nextend-exclude = ["x"]\n[tool.pyright]\ntypeCheckingMode = "basic"\n',
    entries: ["pyright typeCheckingMode basic", "ruff exclude x"],
    seeded: '[tool.ruff.lint]\nignore = ["E741"]\n',
    added: "ruff ignore E741",
  },
  {
    collector: markdownlint,
    path: ".markdownlint-cli2.jsonc",
    base: '{\n  "noInlineConfig": true,\n  "config": { "line-length": false, "MD024": { "siblings_only": true }, "MD001": true },\n  "ignores": ["**/dist/**"],\n}',
    entries: [
      "ignore **/dist/**",
      "off line-length",
      'options MD024 {"siblings_only":true}',
    ],
    seeded: '{ "config": {} }',
    added: "inline-config allowed",
  },
  {
    collector: oxfmt,
    path: ".oxfmtrc.json",
    base: '{ "printWidth": 80, "ignorePatterns": ["dist/", "!pkg/dist/"] }',
    entries: ["ignore !pkg/dist/", "ignore dist/"],
    seeded: '{ "ignorePatterns": ["src/legacy/"] }',
    added: "ignore src/legacy/",
  },
  {
    collector: jscpd,
    path: ".jscpd.json",
    base: '{ "minTokens": 70, "ignore": ["**/dist/**"] }',
    entries: ["ignore **/dist/**"],
    seeded: '{ "ignore": ["src/**"] }',
    added: "ignore src/**",
  },
  {
    collector: jscpd,
    path: ".jscpd-languages.json",
    base: '{ "ignore": ["gen/**"], "scans": [{ "ignorePattern": ["^import .*$"], "languages": { "go": {}, "swift": {} } }] }',
    entries: ["ignore gen/**", "ignore-pattern ^import .*$ @ go,swift"],
    seeded:
      '{ "scans": [{ "skipComments": true, "languages": { "java": {} } }] }',
    added: "skip-comments @ java",
  },
  {
    collector: knip,
    path: "knip.json",
    base: JSON.stringify({
      playwright: false,
      ignore: ["a/**"],
      ignoreExportsUsedInFile: true,
      workspaces: { "packages/x": { ignoreDependencies: ["dep"] } },
      rules: { exports: "error", types: "off" },
    }),
    entries: [
      "ignore a/** @ .",
      "ignoreDependencies dep @ packages/x",
      "ignoreExportsUsedInFile true @ .",
      "playwright false",
      "rule types off",
    ],
    seeded: JSON.stringify({
      workspaces: { "packages/x": { ignoreBinaries: ["go"] } },
    }),
    added: "ignoreBinaries go @ packages/x",
  },
  {
    collector: phpstan,
    path: "packages/forum/phpstan.neon",
    base: "parameters:\n  level: 10\n  checkA: true\n  vendor:\n    allRules: false\n",
    entries: ["off vendor.allRules"],
    seeded: "parameters:\n  level: 10\n  excludePaths:\n    - addon/legacy\n",
    added: "exclude addon/legacy",
  },
  {
    collector: phpstan,
    path: "packages/forum/phpstan.neon",
    base: "parameters:\n  level: 9\n",
    entries: ["level 9"],
    seeded: "parameters:\n  level: 10\n  ignoreErrors:\n    - '#mixed#'\n",
    added: "ignore #mixed#",
  },
  {
    collector: phpstan,
    path: "packages/forum/phpstan.neon",
    base: "parameters:\n  level: 10\n  disallowedSuperglobals:\n    - superglobal:\n        - $_GET\n        - $_POST\n      message: use the request\n      allowIn:\n        - runtime/a.php\n        - runtime/b.php\n      allowInUse: true\n",
    entries: [
      "disallowedSuperglobals $_GET,$_POST allowIn runtime/a.php",
      "disallowedSuperglobals $_GET,$_POST allowIn runtime/b.php",
      "disallowedSuperglobals $_GET,$_POST allowInUse true",
    ],
    seeded:
      "parameters:\n  level: 10\n  disallowedFunctionCalls:\n    - function: 'exec()'\n      allowIn: [addon/legacy/*]\n",
    added: "disallowedFunctionCalls exec() allowIn addon/legacy/*",
  },
  {
    collector: gitleaks,
    path: ".gitleaks.toml",
    base: "[extend]\nuseDefault = true\n[[allowlists]]\npaths = ['''a/''']\nregexes = ['''^x$''']\n",
    entries: ["allowlist path a/", "allowlist regex ^x$"],
    seeded:
      "[[rules]]\nid = \"custom\"\nregex = '''k'''\n[[rules.allowlists]]\nstopwords = [\"example\"]\n",
    added: "rule custom allowlist stopword example",
  },
  {
    collector: trivyignore,
    path: ".trivyignore",
    base: "# No active Trivy CVE ignores.\n",
    entries: [],
    seeded: "CVE-2026-0001\n",
    added: "ignore CVE-2026-0001",
  },
  {
    collector: shellcheckrc,
    path: ".shellcheckrc",
    base: "enable=all\nseverity=style\n",
    entries: [],
    seeded: "disable=SC2046\n",
    added: "disable SC2046",
  },
  {
    collector: complianceExemptions,
    path: "scripts/checks/compliance-required-scripts.ts",
    base: 'export const complianceExemptions = new Set(\n  `\npackages/a:build\n`\n    .trim()\n    .split("\\n"),\n);\n',
    entries: ["exempt packages/a:build"],
    seeded:
      'export const complianceExemptions = new Set(`\npackages/b:lint\n`.trim().split("\\n"));',
    added: "exempt packages/b:lint",
  },
  {
    collector: lintScripts,
    path: "packages/p/package.json",
    base: JSON.stringify({
      scripts: {
        lint: "oxlint-run . --max-warnings=0 && swiftlint lint --quiet",
        test: "vitest run --exclude '**/*.integration.test.ts'",
      },
    }),
    entries: [],
    seeded: JSON.stringify({
      scripts: { "lint:ts": "node ./dist/oxlint-run.js . --quiet" },
    }),
    added: "flag lint:ts oxlint-run --quiet",
  },
  {
    collector: toolWrappers,
    path: "scripts/tools/shellcheck.ts",
    base: 'await run(["shellcheck", "--severity=style", ...files]);',
    entries: [],
    seeded: 'await run(["shellcheck", "--severity=warning", ...files]);',
    added: "flag shellcheck --severity=warning",
  },
];

function snapshotOf(path: string, entries: Iterable<string>): Snapshot {
  const sorted = [...entries].sort();
  return new Map(sorted.length === 0 ? [] : [[path, sorted]]);
}

function legacySection(snapshot: Snapshot): Recorded {
  return Object.fromEntries(
    [...snapshot].map(([path, entries]) => [
      path,
      Object.fromEntries(entries.map((entry) => [entry, LEGACY_REASON])),
    ]),
  );
}

describe.each(CASES)("$collector.family ($path)", (fixture) => {
  const { collector, path, base, entries, seeded, added } = fixture;
  const baseEntries = collector.entries(path, base);
  const seededEntries = new Set([
    ...baseEntries.keys(),
    ...collector.entries(path, seeded).keys(),
  ]);

  test("reads exactly the expected entries", () => {
    expect(collectorFor(path)).toBe(collector);
    expect([...baseEntries.keys()].sort()).toStrictEqual(entries);
  });

  test("a seeded relaxation fails until recorded, and a stale record fails", () => {
    const baseSnapshot = snapshotOf(path, baseEntries.keys());
    const seededSnapshot = snapshotOf(path, seededEntries);
    const recordedBase = legacySection(baseSnapshot);
    expect(judgeSnapshot(baseSnapshot, recordedBase)).toStrictEqual([]);
    expect(judgeSnapshot(seededSnapshot, recordedBase)).toContain(
      `new config-level suppression in ${path}: "${added}". Remove it, or add it to "config-suppressions" in .quality-baseline.json with a reason.`,
    );
    expect(
      judgeSnapshot(baseSnapshot, legacySection(seededSnapshot)),
    ).toContain(
      `${path} no longer has "${added}"; remove it from .quality-baseline.json.`,
    );
  });

  test("the seeded relaxation cannot be filed as legacy", () => {
    const filed = legacySection(snapshotOf(path, seededEntries));
    expect(
      legacyFailures(filed, {}, (config, entry) =>
        config === path ? baseEntries.has(entry) : false,
      ),
    ).toStrictEqual([
      `${path}: "${added}" is new since the merge base; it needs a real reason, not "${LEGACY_REASON}".`,
    ]);
  });
});

describe("collector registry", () => {
  test("every collector has a fixture", () => {
    expect(new Set(CASES.map((fixture) => fixture.collector))).toStrictEqual(
      new Set(COLLECTORS.filter((collector) => collector !== languageCoverage)),
    );
  });

  test("sandbox configs and unrelated files are not read", () => {
    expect(collectorFor("sandbox/practice/x/.oxfmtrc.json")).toBeUndefined();
    expect(collectorFor("packages/p/src/index.ts")).toBeUndefined();
    expect(collectorFor("scripts/tools/shellcheck.test.ts")).toBe(undefined);
  });
});

describe("languageCoverage", () => {
  const path = "scripts/checks/language-coverage/exemptions.json";

  test("keeps the reason each exemption states", () => {
    const entries = languageCoverage.entries(
      path,
      JSON.stringify({
        exemptions: [
          { pattern: "**/*.png", aspect: "both", reason: "image asset" },
          { pattern: "**/*.lock", aspect: "lint", reason: " " },
        ],
      }),
    );
    expect([...entries]).toStrictEqual([
      ["exempt both **/*.png", "image asset"],
      ["exempt lint **/*.lock", undefined],
    ]);
  });
});

describe("commandFlags", () => {
  test("only flags that loosen the linter they follow count", () => {
    expect(commandFlags("swiftlint lint --quiet --strict")).toStrictEqual([]);
    expect(commandFlags("oxlint-run . --max-warnings=0")).toStrictEqual([]);
    expect(
      commandFlags(
        "astro check && oxlint-run . --max-warnings=5 --disable-nested-config",
      ),
    ).toStrictEqual([
      "oxlint-run --max-warnings=5",
      "oxlint-run --disable-nested-config",
    ]);
    expect(
      commandFlags("uvx ruff@0.17.6 check --exit-zero . || :"),
    ).toStrictEqual(["ruff --exit-zero", "swallows-failure"]);
    expect(commandFlags("cargo clippy -- -A clippy::pedantic")).toStrictEqual([
      "clippy -A",
    ]);
    expect(
      commandFlags("mise exec rust -- cargo-clippy -A clippy::pedantic"),
    ).toStrictEqual(["cargo-clippy -A"]);
  });

  test("a compliance file without the literal throws", () => {
    expect(() =>
      complianceExemptions.entries(
        "scripts/checks/compliance-required-scripts.ts",
        "export const complianceExemptions = new Set<string>();",
      ),
    ).toThrow(/no complianceExemptions template literal/u);
  });
});
