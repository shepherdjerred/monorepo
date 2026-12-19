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

function violation(rule: string): string {
  return `<violation beginline="1" endline="1" begincolumn="1" endcolumn="2" rule="${rule}" ruleset="Custom" priority="3">\nmessage\n</violation>`;
}

function report(files: Record<string, string[]>, extra = ""): string {
  const body = Object.entries(files)
    .map(
      ([file, rules]) =>
        `<file name="${PLUGIN}/${file}">\n${rules.map((rule) => violation(rule)).join("\n")}\n</file>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<pmd xmlns="http://pmd.sourceforge.net/report/2.0.0" version="7.30.0">\n${body}\n${extra}</pmd>\n`;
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
