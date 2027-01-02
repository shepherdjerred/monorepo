import { describe, expect, test, vi } from "vitest";

import {
  budgetOf,
  checkDirectoryFileCounts,
  LIMIT,
  directoryOf,
  findErrors,
  findWarnings,
  isCountedPath,
  reportedDirectories,
  tallyDirectories,
  WARN_THRESHOLD,
} from "./check-directory-file-counts.ts";

const tracked = { files: new Array<string>() };
const trackedExistingFiles = () => Promise.resolve(tracked.files);

/** `n` distinct paths directly inside `directory`. */
function filesIn(directory: string, count: number, suffix = ".ts"): string[] {
  return Array.from(
    { length: count },
    (_, index) => `${directory}/module-${index.toString()}${suffix}`,
  );
}

describe("the limit", () => {
  test("the advisory threshold is below the limit", () => {
    expect(WARN_THRESHOLD).toBeLessThan(LIMIT);
  });
});

describe("isCountedPath", () => {
  test("counts every code extension in scope", () => {
    for (const extension of [
      "ts",
      "tsx",
      "js",
      "jsx",
      "mjs",
      "cjs",
      "rs",
      "go",
      "py",
      "swift",
      "cs",
      "astro",
    ]) {
      expect(isCountedPath(`packages/x/src/a.${extension}`)).toBe(true);
    }
  });

  test("ignores non-code files", () => {
    expect(isCountedPath("packages/x/src/data.json")).toBe(false);
    expect(isCountedPath("packages/x/README.md")).toBe(false);
    expect(isCountedPath("packages/x/run.sh")).toBe(false);
    expect(isCountedPath("packages/streambot/test/fixtures/a.dopus")).toBe(
      false,
    );
  });

  test("excludes sandbox, which is marked do-not-modify", () => {
    expect(isCountedPath("sandbox/archive/glance/a.ts")).toBe(false);
    expect(isCountedPath("sandbox/poc/b.ts")).toBe(false);
  });

  test("does not mistake a directory named sandbox elsewhere for the root one", () => {
    expect(isCountedPath("packages/x/sandbox/a.ts")).toBe(true);
  });

  test("excludes generated trees, which are machine output", () => {
    expect(
      isCountedPath("packages/homelab/src/cdk8s/generated/helm/loki.types.ts"),
    ).toBe(false);
    expect(isCountedPath("packages/x/generated/client.ts")).toBe(false);
    expect(isCountedPath("generated/root.ts")).toBe(false);
  });

  test("still counts authored files whose name contains generated", () => {
    expect(
      isCountedPath("packages/homelab/src/cdk8s/src/version-map.generated.ts"),
    ).toBe(true);
  });

  test("is not fooled by an extension appearing mid-path", () => {
    expect(isCountedPath("packages/x.ts/notes.md")).toBe(false);
  });
});

describe("budgetOf", () => {
  test("routes colocated tests to the test budget", () => {
    expect(budgetOf("src/challenges/settle.test.ts")).toBe("test");
    expect(budgetOf("src/challenges/settle.spec.tsx")).toBe("test");
  });

  test("routes everything else to the source budget", () => {
    expect(budgetOf("src/challenges/settle.ts")).toBe("source");
  });

  test("does not treat an integration test as a source file", () => {
    // `.integration.test.ts` still ends in `.test.ts`.
    expect(budgetOf("src/challenges/settle.integration.test.ts")).toBe("test");
  });

  test("does not misread a module whose name merely contains 'test'", () => {
    expect(budgetOf("src/challenges/test-fixtures.ts")).toBe("source");
    expect(budgetOf("src/challenges/latest.ts")).toBe("source");
  });

  /**
   * The budget split only means anything if a test is recognised as a test in
   * the language it is written in. Charging these to the source budget would
   * make a directory of 20 modules and their 20 tests fail a 25-module limit it
   * never exceeded.
   */
  test("recognises Go's convention", () => {
    expect(budgetOf("internal/provider/resource_test.go")).toBe("test");
    expect(budgetOf("internal/provider/resource.go")).toBe("source");
  });

  test("recognises Python's conventions", () => {
    expect(budgetOf("scripts/test_audit.py")).toBe("test");
    expect(budgetOf("scripts/audit_test.py")).toBe("test");
    expect(budgetOf("scripts/audit.py")).toBe("source");
    // `test_` is a filename prefix, not a substring of the path.
    expect(budgetOf("test_helpers/audit.py")).toBe("source");
  });

  test("recognises Swift's XCTest convention", () => {
    expect(budgetOf("Tests/TaskNotesKitTests/RecurrenceTests.swift")).toBe(
      "test",
    );
    expect(budgetOf("Tests/TaskNotesKitTests/RecurrenceTest.swift")).toBe(
      "test",
    );
    expect(budgetOf("Sources/TaskNotesKit/Recurrence.swift")).toBe("source");
  });

  test("recognises C#'s convention", () => {
    expect(budgetOf("src/QuotaBarTests.cs")).toBe("test");
    expect(budgetOf("src/QuotaBar.cs")).toBe("source");
  });

  test("recognises Rust's suffix convention", () => {
    expect(budgetOf("crates/core/src/recurrence_test.rs")).toBe("test");
    expect(budgetOf("crates/core/src/recurrence.rs")).toBe("source");
  });

  test("does not let one language's convention classify another's files", () => {
    // `_test.go` must not make `_test.ts` a test by the Go rule, and Swift's
    // `Tests.swift` must not reach a `.ts` file.
    expect(budgetOf("src/thing_test.ts")).toBe("source");
    expect(budgetOf("src/Tests.ts")).toBe("source");
  });
});

describe("directoryOf", () => {
  test("returns the immediate parent", () => {
    expect(directoryOf("packages/x/src/a.ts")).toBe("packages/x/src");
  });

  test("maps repository-root files to '.'", () => {
    expect(directoryOf("eslint.config.ts")).toBe(".");
  });
});

describe("tallyDirectories", () => {
  test("keeps the two budgets independent", () => {
    const tallies = tallyDirectories([
      ...filesIn("src/challenges", 30),
      ...filesIn("src/challenges", 40, ".test.ts"),
    ]);
    expect(tallies.get("src/challenges")).toEqual({
      directory: "src/challenges",
      source: 30,
      test: 40,
    });
  });

  test("counts direct children only, not descendants", () => {
    const tallies = tallyDirectories([
      "src/challenges/a.ts",
      "src/challenges/dares/b.ts",
      "src/challenges/dares/c.ts",
    ]);
    expect(tallies.get("src/challenges")?.source).toBe(1);
    expect(tallies.get("src/challenges/dares")?.source).toBe(2);
  });

  test("omits directories holding no code files", () => {
    expect(tallyDirectories(["docs/guide.md"]).size).toBe(0);
  });
});

describe("findErrors", () => {
  test("fails a directory over the limit", () => {
    const tallies = tallyDirectories(filesIn("src/challenges", LIMIT + 1));
    expect(findErrors(tallies.values())).toEqual([
      { directory: "src/challenges", budget: "source", count: LIMIT + 1 },
    ]);
  });

  test("passes a directory exactly at the limit", () => {
    const tallies = tallyDirectories(filesIn("src/challenges", LIMIT));
    expect(findErrors(tallies.values())).toEqual([]);
  });

  test("fails on the test budget alone", () => {
    const tallies = tallyDirectories([
      ...filesIn("test", 2),
      ...filesIn("test", LIMIT + 1, ".test.ts"),
    ]);
    expect(findErrors(tallies.values())).toEqual([
      { directory: "test", budget: "test", count: LIMIT + 1 },
    ]);
  });

  test("a directory at the limit in both budgets still passes", () => {
    const tallies = tallyDirectories([
      ...filesIn("src/challenges", LIMIT),
      ...filesIn("src/challenges", LIMIT, ".test.ts"),
    ]);
    expect(findErrors(tallies.values())).toEqual([]);
  });

  test("reports the worst offender first", () => {
    const tallies = tallyDirectories([
      ...filesIn("src/small", LIMIT + 1),
      ...filesIn("src/big", LIMIT + 90),
    ]);
    expect(findErrors(tallies.values()).map((v) => v.directory)).toEqual([
      "src/big",
      "src/small",
    ]);
  });

  test("honours an explicit limit", () => {
    const tallies = tallyDirectories(filesIn("src/challenges", LIMIT + 1));
    expect(findErrors(tallies.values(), LIMIT)).toHaveLength(1);
    expect(findErrors(tallies.values(), LIMIT + 1)).toEqual([]);
  });
});

describe("findWarnings", () => {
  test("advises above the threshold but below the limit", () => {
    const tallies = tallyDirectories(filesIn("src/x", WARN_THRESHOLD + 1));
    expect(findWarnings(tallies.values())).toEqual([
      {
        directory: "src/x",
        budget: "source",
        count: WARN_THRESHOLD + 1,
      },
    ]);
  });

  test("stays silent at the threshold", () => {
    const tallies = tallyDirectories(filesIn("src/x", WARN_THRESHOLD));
    expect(findWarnings(tallies.values())).toEqual([]);
  });

  test("does not also warn about something already erroring", () => {
    const tallies = tallyDirectories(filesIn("src/x", LIMIT + 1));
    expect(findWarnings(tallies.values())).toEqual([]);
    expect(findErrors(tallies.values())).toHaveLength(1);
  });
});

describe("reportedDirectories — staged-file scoping", () => {
  test("returns undefined for a full-repository run", () => {
    expect(reportedDirectories(undefined)).toBeUndefined();
    expect(reportedDirectories([])).toBeUndefined();
  });

  test("selects the directories the staged files live in", () => {
    expect([
      ...(reportedDirectories([
        "src/challenges/a.ts",
        "src/challenges/b.ts",
        "src/reports/c.ts",
      ]) ?? []),
    ]).toEqual(["src/challenges", "src/reports"]);
  });

  test("ignores staged files that carry no budget", () => {
    expect([...(reportedDirectories(["docs/guide.md"]) ?? [])]).toEqual([]);
  });

  /**
   * The defect this check exists to avoid: scoping by staged files must select
   * directories, never supply the counts. Counting the staged files themselves
   * would report `1` for a single file added to an over-limit directory.
   */
  test("staging one file into an over-limit directory still fails", () => {
    const staged = ["src/challenges/newly-added.ts"];
    const selected = reportedDirectories(staged);
    expect(selected?.has("src/challenges")).toBe(true);

    // Counts come from the directory's full contents, not from `staged`.
    const wholeRepository = [
      ...filesIn("src/challenges", LIMIT + 1),
      ...staged,
      ...filesIn("src/elsewhere", 3),
    ];
    const tallies = [...tallyDirectories(wholeRepository).values()].filter(
      (tally) => selected?.has(tally.directory) ?? true,
    );

    expect(findErrors(tallies)).toHaveLength(1);
    // Had the counts come from `staged`, this would have been 1 and passed.
    expect(findErrors(tallies)[0]?.count).toBeGreaterThan(LIMIT);
  });

  test("an unrelated over-limit directory is not reported in staged mode", () => {
    const selected = reportedDirectories(["src/elsewhere/a.ts"]);
    const tallies = [
      ...tallyDirectories([
        ...filesIn("src/challenges", LIMIT + 1),
        ...filesIn("src/elsewhere", 3),
      ]).values(),
    ].filter((tally) => selected?.has(tally.directory) ?? true);

    expect(findErrors(tallies)).toEqual([]);
  });
});

describe("checkDirectoryFileCounts", () => {
  test("warns near the limit and throws above it", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => null);
    const error = vi.spyOn(console, "error").mockImplementation(() => null);
    try {
      tracked.files = filesIn("src/near", WARN_THRESHOLD + 1);
      await checkDirectoryFileCounts(undefined, { trackedExistingFiles });
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("WARN: src/near has"),
      );

      tracked.files = filesIn("src/over", LIMIT + 1);
      await expect(
        checkDirectoryFileCounts(["src/over/module-0.ts"], {
          trackedExistingFiles,
        }),
      ).rejects.toThrow("1 directory budget(s) exceed the limit");
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("ERROR: src/over has"),
      );
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });
});
