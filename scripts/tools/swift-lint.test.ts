import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { swiftFormatter } from "./swift-format/swift-format.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const SWIFTLINT_BASE_CONFIG = path.join(
  REPO_ROOT,
  "packages/swift-config/.swiftlint.base.yml",
);
const SWIFT_FORMAT_CONFIG = path.join(REPO_ROOT, ".swift-format");
const XCODE_DEV_DIR = "/Applications/Xcode.app/Contents/Developer";

const SwiftLintViolationSchema = z.object({
  rule_id: z.string(),
});
const SwiftLintReportSchema = z.array(SwiftLintViolationSchema);

function swiftLintEnv(): Record<string, string | undefined> {
  if (process.platform === "darwin") {
    return {
      ...Bun.env,
      DEVELOPER_DIR: Bun.env["DEVELOPER_DIR"] ?? XCODE_DEV_DIR,
    };
  }
  return { ...Bun.env };
}

function runSwiftLint(filePath: string): {
  exitCode: number;
  ruleIds: Set<string>;
  stderr: string;
} {
  const proc = Bun.spawnSync(
    [
      "swiftlint",
      "lint",
      "--strict",
      "--quiet",
      "--no-cache",
      "--config",
      SWIFTLINT_BASE_CONFIG,
      "--reporter",
      "json",
      filePath,
    ],
    {
      cwd: REPO_ROOT,
      env: swiftLintEnv(),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const stdout = proc.stdout.toString().trim();
  const stderr = proc.stderr.toString().trim();
  const parsed =
    stdout.length > 0 ? SwiftLintReportSchema.parse(JSON.parse(stdout)) : [];
  return {
    exitCode: proc.exitCode ?? 1,
    ruleIds: new Set(parsed.map((item) => item.rule_id)),
    stderr,
  };
}

function runSwiftFormatLint(filePath: string): {
  exitCode: number;
  output: string;
} {
  const { command, env } = swiftFormatter();
  const proc = Bun.spawnSync(
    [
      ...command,
      "lint",
      "--strict",
      "--configuration",
      SWIFT_FORMAT_CONFIG,
      filePath,
    ],
    {
      cwd: REPO_ROOT,
      env: { ...Bun.env, ...env },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  return {
    exitCode: proc.exitCode ?? 1,
    output: `${proc.stdout.toString()}\n${proc.stderr.toString()}`.trim(),
  };
}

const DISABLE_COMMENT = ["// swiftlint", "disable force_unwrapping"].join(":");

describe.skipIf(process.platform === "win32")(
  "SwiftLint and swift-format real fixtures",
  () => {
    let tempDir = "";

    beforeEach(async () => {
      tempDir = await mkdtemp(path.join(tmpdir(), "swift-lint-fixture-"));
    });

    afterEach(async () => {
      if (tempDir.length > 0) {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    test("accepts clean strict Swift with both swiftlint and swift-format", async () => {
      const filePath = path.join(tempDir, "CleanFixture.swift");
      await Bun.write(
        filePath,
        [
          "enum Choice {",
          "    case first",
          "    case second",
          "}",
          "",
          "func describe(_ choice: Choice, items: [String]) -> String {",
          '    guard !items.isEmpty else { return "empty" }',
          "    switch choice {",
          "    case .first:",
          '        return items.min() ?? "none"',
          "    case .second:",
          '        return items.first(where: { !$0.isEmpty }) ?? "none"',
          "    }",
          "}",
          "",
        ].join("\n"),
      );

      const lintResult = runSwiftLint(filePath);
      expect(lintResult.stderr).toBe("");
      expect(lintResult.exitCode).toBe(0);
      expect([...lintResult.ruleIds]).toEqual([]);

      const formatResult = runSwiftFormatLint(filePath);
      expect(formatResult.exitCode).toBe(0);
    });

    test("rejects seeded SwiftLint semantic and custom-rule violations", async () => {
      const filePath = path.join(tempDir, "ViolationsFixture.swift");
      await Bun.write(
        filePath,
        [
          "enum Choice {",
          "    case first",
          "    case second",
          "}",
          "",
          "func badSemantic(_ choice: Choice, text: String, items: [Int], optional: Int?) -> Int {",
          "    var flag = false",
          "    flag = !flag",
          "    let iuo: Int! = optional",
          "    let unwrapped = optional!",
          "    let emptyArr = items.count == 0",
          '    let emptyStr = text == ""',
          "    let firstMatch = items.filter { $0 > 0 }.first",
          "    let minItem = items.sorted().first",
          "    let redundantCoalesce = optional ?? nil",
          "    if 0 == unwrapped { return 0 }",
          "    let _ = (flag, iuo, emptyArr, emptyStr, firstMatch, minItem, redundantCoalesce)",
          "    switch choice {",
          "    default:",
          "        return 1",
          "    }",
          "}",
          "",
          "func badCustomRules() throws {",
          '    print("leak")',
          "    _ = try? badCustomRules()",
          "    _ = unsafeBitCast(0, to: Int.self)",
          "}",
          DISABLE_COMMENT,
          "",
        ].join("\n"),
      );

      const result = runSwiftLint(filePath);
      expect(result.exitCode).not.toBe(0);
      for (const expectedRule of [
        "force_unwrapping",
        "implicitly_unwrapped_optional",
        "empty_count",
        "empty_string",
        "first_where",
        "sorted_first_last",
        "toggle_bool",
        "yoda_condition",
        "redundant_nil_coalescing",
        "banned_switch_default",
        "banned_print",
        "banned_optional_try",
        "banned_unsafe_escape",
        "banned_disable_comment",
      ]) {
        expect(result.ruleIds).toContain(expectedRule);
      }
    });

    test("rejects unformatted Swift and newly enabled swift-format lint rules", async () => {
      const filePath = path.join(tempDir, "FormatViolationFixture.swift");
      await Bun.write(
        filePath,
        [
          "func badFormat(_ items: [Int]) {",
          "  var maybe: Int!",
          "  var empty = [String]()",
          "  for item in items {",
          "    guard item > 0 else { continue }",
          "    empty.append(String(item))",
          "  }",
          "  maybe = empty.count",
          "  _ = (empty, maybe)",
          "}",
          "",
        ].join("\n"),
      );

      const result = runSwiftFormatLint(filePath);
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("NeverUseImplicitlyUnwrappedOptionals");
      expect(result.output).toContain("AlwaysUseLiteralForEmptyCollectionInit");
      expect(result.output).toContain("UseWhereClausesInForLoops");
    });
  },
);
