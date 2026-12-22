import { describe, expect, it } from "vitest";
import {
  addReport,
  compareCounts,
  decide,
  parseBaseline,
  parseOptions,
  PROCESSING_ERROR,
  serializeBaseline,
  type RatchetCounts,
} from "./pmd-ratchet.ts";

const PLUGIN = "/repo/plugin";
const RUNNER = "modules/snd/src/main/java/x/MatchRunner.java";
const SHOP = "modules/shops/src/main/java/x/Shop.java";
const WIRE_CODEC =
  "../client/src/main/java/com/shepherdjerred/thestorm/client/wire/DuelMarker.java";

function violation(rule: string): string {
  return `<violation beginline="1" endline="1" begincolumn="1" endcolumn="2" rule="${rule}" ruleset="Custom" priority="3">\nmessage\n</violation>`;
}

function rawReport(files: Record<string, string[]>, extra = ""): string {
  const body = Object.entries(files)
    .map(
      ([file, rules]) =>
        `<file name="${file}">\n${rules.map((rule) => violation(rule)).join("\n")}\n</file>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<pmd xmlns="http://pmd.sourceforge.net/report/2.0.0" version="7.30.0">\n${body}\n${extra}</pmd>\n`;
}

function report(files: Record<string, string[]>, extra = ""): string {
  return rawReport(
    Object.fromEntries(
      Object.entries(files).map(([file, rules]) => [
        `${PLUGIN}/${file}`,
        rules,
      ]),
    ),
    extra,
  );
}

function measure(...xml: string[]): RatchetCounts {
  const counts: RatchetCounts = new Map();
  for (const text of xml) addReport(counts, text, PLUGIN);
  return counts;
}

const baseline = parseBaseline({
  AvoidCatchingGenericException: { [RUNNER]: 2 },
  MethodLength: { [RUNNER]: 1 },
});

describe("pmd ratchet", () => {
  it("passes when every count matches the baseline", () => {
    const current = measure(
      report({ [RUNNER]: ["AvoidCatchingGenericException", "MethodLength"] }),
      report({ [RUNNER]: ["AvoidCatchingGenericException"] }),
    );
    expect(compareCounts(baseline, current)).toEqual({
      increases: [],
      decreases: [],
    });
  });

  it("fails a new long method in a file the baseline does not list", () => {
    const current = measure(
      report({
        [RUNNER]: [
          "AvoidCatchingGenericException",
          "AvoidCatchingGenericException",
          "MethodLength",
        ],
        [SHOP]: ["MethodLength"],
      }),
    );
    expect(compareCounts(baseline, current).increases).toEqual([
      { rule: "MethodLength", file: SHOP, baseline: 0, current: 1 },
    ]);
  });

  it("fails one more generic catch in a file already in the baseline", () => {
    const current = measure(
      report({
        [RUNNER]: [
          "AvoidCatchingGenericException",
          "AvoidCatchingGenericException",
          "AvoidCatchingGenericException",
          "MethodLength",
        ],
      }),
    );
    expect(compareCounts(baseline, current).increases).toEqual([
      {
        rule: "AvoidCatchingGenericException",
        file: RUNNER,
        baseline: 2,
        current: 3,
      },
    ]);
  });

  it("reports a fixed finding as a decrease to tighten", () => {
    const current = measure(
      report({ [RUNNER]: ["AvoidCatchingGenericException", "MethodLength"] }),
    );
    expect(compareCounts(baseline, current)).toEqual({
      increases: [],
      decreases: [
        {
          rule: "AvoidCatchingGenericException",
          file: RUNNER,
          baseline: 2,
          current: 1,
        },
      ],
    });
  });

  it("counts a file PMD could not analyse as a processing error", () => {
    const current = measure(
      report(
        {},
        `<error filename="${PLUGIN}/${SHOP}" msg="ContextedRuntimeException &amp; more">\n<![CDATA[trace]]>\n</error>\n`,
      ),
    );
    expect(compareCounts(new Map(), current).increases).toEqual([
      { rule: PROCESSING_ERROR, file: SHOP, baseline: 0, current: 1 },
    ]);
  });

  it("refuses a report whose ruleset failed to configure", () => {
    expect(() =>
      measure(
        report({}, `<configerror rule="MethodLength" msg="bad xpath"/>\n`),
      ),
    ).toThrow(/PMD configuration error/u);
  });

  it("writes rules and files in sorted order", () => {
    const current = measure(
      report({ [RUNNER]: ["MethodLength"], [SHOP]: ["MethodLength"] }),
    );
    expect(serializeBaseline(current)).toBe(
      `${JSON.stringify({ MethodLength: { [SHOP]: 1, [RUNNER]: 1 } }, null, 2)}\n`,
    );
  });

  it("rejects a baseline entry that is not a positive count", () => {
    expect(() => parseBaseline({ MethodLength: { [RUNNER]: 0 } })).toThrow();
  });

  describe("increase path", () => {
    const grown = compareCounts(
      baseline,
      measure(
        report({
          [RUNNER]: [
            "AvoidCatchingGenericException",
            "AvoidCatchingGenericException",
            "MethodLength",
          ],
          [SHOP]: ["MethodLength"],
        }),
      ),
    );

    it("fails an increase by default, even under --update", () => {
      for (const argv of [[], ["--update"]]) {
        const outcome = decide(parseOptions(argv), grown);
        expect(outcome.exitCode).toBe(1);
        expect(outcome.write).toBe(false);
        expect(outcome.messages.join("\n")).toContain(
          `MethodLength ${SHOP}: 0 -> 1`,
        );
      }
    });

    it("writes an increase under --update --allow-increase and names it", () => {
      const outcome = decide(
        parseOptions(["--update", "--allow-increase"]),
        grown,
      );
      expect(outcome.exitCode).toBe(0);
      expect(outcome.write).toBe(true);
      expect(outcome.messages.join("\n")).toContain(
        `MethodLength ${SHOP}: 0 -> 1`,
      );
    });

    it("rejects --allow-increase without --update", () => {
      expect(() => parseOptions(["--allow-increase"])).toThrow(
        /--allow-increase only applies together with --update/u,
      );
    });
  });
});

describe("pmd ratchet report path normalization", () => {
  it("accepts already-relativized plugin and shared client wire paths", () => {
    const current = measure(
      rawReport({
        [RUNNER]: [
          "AvoidCatchingGenericException",
          "AvoidCatchingGenericException",
          "MethodLength",
        ],
        [WIRE_CODEC]: ["RecordComponentCount"],
      }),
    );
    expect(compareCounts(baseline, current)).toEqual({
      increases: [
        {
          rule: "RecordComponentCount",
          file: WIRE_CODEC,
          baseline: 0,
          current: 1,
        },
      ],
      decreases: [],
    });
  });

  it("normalizes foreign-worktree POSIX paths restored from Gradle build cache", () => {
    const foreignPluginFile = `/Users/jerred/.herdr/worktrees/monorepo/other-wt/packages/the-storm/plugin/${RUNNER}`;
    const foreignClientFile =
      "/Users/jerred/.herdr/worktrees/monorepo/other-wt/packages/the-storm/client/src/main/java/com/shepherdjerred/thestorm/client/wire/DuelMarker.java";
    const current = measure(
      rawReport({
        [foreignPluginFile]: [
          "AvoidCatchingGenericException",
          "AvoidCatchingGenericException",
          "MethodLength",
        ],
        [foreignClientFile]: ["RecordComponentCount"],
      }),
    );
    expect(compareCounts(baseline, current)).toEqual({
      increases: [
        {
          rule: "RecordComponentCount",
          file: WIRE_CODEC,
          baseline: 0,
          current: 1,
        },
      ],
      decreases: [],
    });
  });

  it("normalizes foreign-worktree Windows paths restored from Gradle build cache", () => {
    const foreignWinPluginFile = String.raw`C:\worktrees\other\packages\the-storm\plugin\modules\snd\src\main\java\x\MatchRunner.java`;
    const foreignWinClientFile = String.raw`C:\worktrees\other\packages\the-storm\client\src\main\java\com\shepherdjerred\thestorm\client\wire\DuelMarker.java`;
    const current = measure(
      rawReport({
        [foreignWinPluginFile]: [
          "AvoidCatchingGenericException",
          "AvoidCatchingGenericException",
          "MethodLength",
        ],
        [foreignWinClientFile]: ["RecordComponentCount"],
      }),
    );
    expect(compareCounts(baseline, current)).toEqual({
      increases: [
        {
          rule: "RecordComponentCount",
          file: WIRE_CODEC,
          baseline: 0,
          current: 1,
        },
      ],
      decreases: [],
    });
  });

  it("normalizes <error filename> paths for relativized and foreign-worktree reports", () => {
    const foreignPosix = `/Users/jerred/.herdr/worktrees/monorepo/other-wt/packages/the-storm/plugin/${SHOP}`;
    const foreignWin = String.raw`C:\worktrees\other\packages\the-storm\plugin\modules\snd\src\main\java\x\MatchRunner.java`;
    const current = measure(
      rawReport(
        {},
        `<error filename="${foreignPosix}" msg="ParseException"/>\n` +
          `<error filename="${foreignWin}" msg="ParseException"/>\n` +
          `<error filename="${WIRE_CODEC}" msg="ParseException"/>\n`,
      ),
    );
    expect(compareCounts(new Map(), current).increases).toEqual([
      { rule: PROCESSING_ERROR, file: WIRE_CODEC, baseline: 0, current: 1 },
      { rule: PROCESSING_ERROR, file: SHOP, baseline: 0, current: 1 },
      { rule: PROCESSING_ERROR, file: RUNNER, baseline: 0, current: 1 },
    ]);
  });

  it("fails loudly on paths outside pluginDir and known package markers", () => {
    const invalidPaths = [
      "/tmp/outside/Foo.java",
      String.raw`C:\outside\Foo.java`,
      "../outside/Foo.java",
      "../../../../other-wt/packages/the-storm/plugin/modules/snd/src/main/java/x/MatchRunner.java",
      "/Users/other/packages/the-storm/plugin/../../etc/passwd",
    ];
    for (const invalidPath of invalidPaths) {
      expect(() =>
        measure(rawReport({ [invalidPath]: ["MethodLength"] })),
      ).toThrow(/PMD report path/u);
      expect(() =>
        measure(
          rawReport({}, `<error filename="${invalidPath}" msg="boom"/>\n`),
        ),
      ).toThrow(/PMD report path/u);
    }
  });
});
