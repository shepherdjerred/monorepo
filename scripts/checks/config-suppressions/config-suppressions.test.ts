import {
  defaultIgnorePatterns,
  recommended,
  type RecommendedOptions,
} from "@shepherdjerred/oxlint-config";
import { describe, expect, test } from "vitest";
import { parseBaseline } from "../../tools/quality-ratchet.ts";
import { RULES } from "../../tools/quality-ratchet-rules.ts";
import { presetVariants } from "./index.ts";
import {
  LEGACY_REASON,
  STATED_REASON,
  TODO_REASON,
  judgeSnapshot,
  legacyCandidates,
  legacyFailures,
  parseBaseRecorded,
  parseSection,
  updateSection,
  writeSection,
  type Section,
  type Snapshot,
} from "./judge.ts";
import {
  OxlintConfigSchema,
  configEntries,
  presetEntries,
} from "./oxlint-entries.ts";

const PRESETS = presetVariants();
const CONFIG = "packages/a/oxlint.config.ts";

function entriesOf(options: RecommendedOptions): string[] {
  return configEntries(
    CONFIG,
    recommended(options),
    PRESETS,
    defaultIgnorePatterns,
  );
}

describe("configEntries", () => {
  test("the plain preset has no relaxation", () => {
    expect(entriesOf({})).toStrictEqual([]);
    expect(entriesOf({ react: true, accessibility: true })).toStrictEqual([]);
  });

  test("records each kind of relaxation", () => {
    expect(
      entriesOf({
        react: true,
        extraIgnores: ["scripts/**"],
        rules: { "no-console": "off" },
        overrides: [
          {
            files: ["src/index.ts", "src/main.ts"],
            rules: {
              "custom-rules/no-re-exports": "off",
              "max-lines": ["error", { max: 750 }],
              complexity: ["warn", { max: 20 }],
            },
          },
        ],
      }),
    ).toStrictEqual([
      "downgrade complexity @ src/index.ts",
      "downgrade complexity @ src/main.ts",
      "ignore scripts/**",
      "off custom-rules/no-re-exports @ src/index.ts",
      "off custom-rules/no-re-exports @ src/main.ts",
      "off no-console @ *",
      'options max-lines [{"max":750}] @ src/index.ts',
      'options max-lines [{"max":750}] @ src/main.ts',
    ]);
  });

  test("a preset rule the config drops is recorded", () => {
    const { "custom-rules/no-re-exports": _dropped, ...rules } =
      recommended({}).rules ?? {};
    expect(
      configEntries(
        CONFIG,
        { ...recommended({}), rules },
        PRESETS,
        defaultIgnorePatterns,
      ),
    ).toStrictEqual(["removed-by-option custom-rules/no-re-exports @ *"]);
  });

  test("a stricter setting is not a relaxation", () => {
    expect(
      entriesOf({
        customRules: { noDtoNaming: true },
        rules: { "no-alert": "error" },
        overrides: [
          {
            files: ["src/a.ts"],
            rules: { "typescript/strict-boolean-expressions": "error" },
          },
          { files: ["src/b.ts"], rules: { "never-enabled": "off" } },
        ],
      }),
    ).toStrictEqual([]);
  });

  test("long options are hashed, and preset settings are tracked", () => {
    expect(
      entriesOf({
        typeAware: false,
        overrides: [
          {
            files: ["src/**/*.ts"],
            rules: {
              "no-restricted-imports": [
                "error",
                {
                  paths: [
                    { name: "date-fns", message: "Use Temporal." },
                    { name: "moment", message: "Use Temporal." },
                  ],
                },
              ],
            },
          },
        ],
      }),
    ).toStrictEqual([
      expect.stringMatching(
        /^options no-restricted-imports sha256:[0-9a-f]{12} @ src\/\*\*\/\*\.ts$/u,
      ),
      "setting options.typeAware false",
    ]);
  });

  test("files an override excludes are a relaxation", () => {
    expect(
      entriesOf({
        overrides: [
          {
            files: ["src/**/*.ts", "src/**/*.tsx"],
            excludeFiles: ["src/shared/time.ts"],
            rules: { "no-restricted-globals": ["error", "Date"] },
          },
        ],
      }),
    ).toStrictEqual([
      "exclude-files src/shared/time.ts @ src/**/*.ts,src/**/*.tsx",
    ]);
  });

  test("a config that does not start with a preset's overrides throws", () => {
    const config = recommended({});
    expect(() =>
      configEntries(
        CONFIG,
        { ...config, overrides: config.overrides?.slice(1) },
        PRESETS,
        defaultIgnorePatterns,
      ),
    ).toThrow(/packages\/a\/oxlint\.config\.ts: its overrides do not start/u);
  });

  test("the preset's own relaxations", () => {
    const entries = presetEntries(
      OxlintConfigSchema.parse(
        recommended({ react: true, accessibility: true }),
      ),
      defaultIgnorePatterns,
    );
    expect(entries).toContain("warn typescript/strict-boolean-expressions");
    expect(entries.some((entry) => entry.includes("no-use-effect"))).toBe(
      false,
    );
    expect(entries).toContain("off typescript/no-explicit-any @ **/*.test.ts");
    expect(entries).toContain("ignore **/dist/**/*");
    expect(entries.filter((entry) => entry.startsWith("ignore "))).toHaveLength(
      defaultIgnorePatterns.length,
    );
  });
});

const SNAPSHOT: Snapshot = new Map([
  [CONFIG, ["ignore scripts/**", "off no-console @ *"]],
]);

function section(reasons: Record<string, string>, pinned: number): Section {
  return { recorded: { [CONFIG]: reasons }, pinned };
}

const LEGACY = section(
  {
    "ignore scripts/**": LEGACY_REASON,
    "off no-console @ *": "CLI: stdout is the interface",
  },
  1,
);

describe("judgeSnapshot", () => {
  test("passes when the snapshot equals the recorded section", () => {
    expect(judgeSnapshot(SNAPSHOT, LEGACY)).toStrictEqual([]);
  });

  test("a seeded new relaxation fails until it is recorded", () => {
    const seeded = new Map([
      [CONFIG, ["ignore scripts/**", "off no-console @ *"]],
      ["packages/b/oxlint.config.ts", ["off no-console @ *"]],
    ]);
    expect(judgeSnapshot(seeded, LEGACY)).toStrictEqual([
      'new config-level suppression in packages/b/oxlint.config.ts: "off no-console @ *". Remove it, or add it to "config-suppressions" in .quality-baseline.json with a reason.',
    ]);
  });

  test("a removed relaxation with a stale entry fails", () => {
    const removed = new Map([[CONFIG, ["ignore scripts/**"]]]);
    expect(judgeSnapshot(removed, LEGACY)).toStrictEqual([
      `${CONFIG} no longer has "off no-console @ *"; remove it from .quality-baseline.json.`,
    ]);
  });

  test("a new entry filed as legacy fails", () => {
    const seeded = new Map([
      [CONFIG, ["ignore scripts/**", "ignore tmp/**", "off no-console @ *"]],
    ]);
    const filedAsLegacy = section(
      { ...LEGACY.recorded[CONFIG], "ignore tmp/**": LEGACY_REASON },
      1,
    );
    expect(judgeSnapshot(seeded, filedAsLegacy)).toStrictEqual([
      `2 entries have the reason "${LEGACY_REASON}" but "config-suppressions-unreviewed" pins 1; a new entry needs a real reason.`,
    ]);
  });

  test("an entry without a reason fails", () => {
    const todo = section(
      { "ignore scripts/**": LEGACY_REASON, "off no-console @ *": TODO_REASON },
      1,
    );
    expect(judgeSnapshot(SNAPSHOT, todo)).toStrictEqual([
      `${CONFIG}: "off no-console @ *" needs a one-line reason in .quality-baseline.json (found "${TODO_REASON}").`,
    ]);
    const blank = section(
      { "ignore scripts/**": LEGACY_REASON, "off no-console @ *": " " },
      1,
    );
    expect(judgeSnapshot(SNAPSHOT, blank)).toHaveLength(1);
  });

  test("the unreviewed pin must fall with the count", () => {
    const reviewed = section(
      { "ignore scripts/**": "build output", "off no-console @ *": "CLI" },
      1,
    );
    expect(judgeSnapshot(SNAPSHOT, reviewed)).toStrictEqual([
      `only 0 entries are "${LEGACY_REASON}"; lower "config-suppressions-unreviewed" from 1 to 0 (--update does this).`,
    ]);
  });

  test("an empty config key fails", () => {
    const empty: Section = {
      recorded: { ...LEGACY.recorded, "packages/c/oxlint.config.ts": {} },
      pinned: 1,
    };
    expect(judgeSnapshot(SNAPSHOT, empty)).toStrictEqual([
      'packages/c/oxlint.config.ts has an empty "config-suppressions" entry; remove it from .quality-baseline.json.',
    ]);
  });
});

describe("stated reasons", () => {
  const STATED = new Map([[CONFIG, new Map([["ignore scripts/**", "build"]])]]);
  const referenced = section(
    {
      "ignore scripts/**": STATED_REASON,
      "off no-console @ *": "CLI: stdout is the interface",
    },
    0,
  );

  test("a reference passes only while the config states the reason", () => {
    expect(judgeSnapshot(SNAPSHOT, referenced, STATED)).toStrictEqual([]);
    expect(judgeSnapshot(SNAPSHOT, referenced)).toStrictEqual([
      `${CONFIG}: "ignore scripts/**" is recorded as "${STATED_REASON}" but ${CONFIG} states no reason for it; state one there or record it in .quality-baseline.json.`,
    ]);
  });

  test("--update references a stated reason instead of writing TODO", () => {
    expect(
      updateSection(SNAPSHOT, { recorded: {}, pinned: 0 }, STATED).recorded,
    ).toStrictEqual({
      [CONFIG]: {
        "ignore scripts/**": STATED_REASON,
        "off no-console @ *": TODO_REASON,
      },
    });
  });
});

const never = (): boolean => false;

describe("legacyFailures", () => {
  test("an entry legacy at the merge base stays legacy", () => {
    expect(
      legacyFailures(LEGACY.recorded, LEGACY.recorded, never),
    ).toStrictEqual([]);
  });

  test("swapping a removed legacy entry for a new one fails", () => {
    const swapped = { [CONFIG]: { "ignore tmp/**": LEGACY_REASON } };
    expect(legacyFailures(swapped, LEGACY.recorded, never)).toStrictEqual([
      `${CONFIG}: "ignore tmp/**" is new since the merge base; it needs a real reason, not "${LEGACY_REASON}".`,
    ]);
    expect(
      legacyFailures(
        swapped,
        LEGACY.recorded,
        (_config, entry) => entry === "ignore tmp/**",
      ),
    ).toStrictEqual([]);
  });

  test("a reviewed entry cannot fall back to legacy", () => {
    const demoted = {
      [CONFIG]: { "off no-console @ *": LEGACY_REASON },
    };
    expect(legacyFailures(demoted, LEGACY.recorded, () => true)).toStrictEqual([
      `${CONFIG}: "off no-console @ *" had the reason "CLI: stdout is the interface" at the merge base; restore it instead of "${LEGACY_REASON}".`,
    ]);
  });

  test("only entries the base did not record are looked up", () => {
    const recorded = {
      [CONFIG]: {
        "ignore scripts/**": LEGACY_REASON,
        "ignore x": LEGACY_REASON,
      },
    };
    expect(legacyCandidates(recorded, LEGACY.recorded)).toStrictEqual(
      new Map([[CONFIG, ["ignore x"]]]),
    );
  });

  test("a base that predates the section records nothing", () => {
    expect(parseBaseRecorded(undefined)).toStrictEqual({});
    expect(parseBaseRecorded('{"file-length": {}}')).toStrictEqual({});
    expect(
      parseBaseRecorded(writeSection('{"file-length": {}}', LEGACY)),
    ).toStrictEqual(LEGACY.recorded);
  });
});

describe("updateSection", () => {
  test("keeps reasons, drops vanished entries, marks new ones TODO and lowers the pin", () => {
    const next = new Map([[CONFIG, ["off no-console @ *", "ignore tmp/**"]]]);
    const updated = updateSection(next, LEGACY);
    expect(updated).toStrictEqual({
      recorded: {
        [CONFIG]: {
          "ignore tmp/**": TODO_REASON,
          "off no-console @ *": "CLI: stdout is the interface",
        },
      },
      pinned: 0,
    });
    expect(judgeSnapshot(next, updated)).toHaveLength(1);
  });

  test("never raises the pin", () => {
    const legacy = section({ "ignore scripts/**": LEGACY_REASON }, 0);
    expect(
      updateSection(new Map([[CONFIG, ["ignore scripts/**"]]]), legacy).pinned,
    ).toBe(0);
  });
});

describe(".quality-baseline.json", () => {
  const counts = Object.fromEntries([
    ...RULES.map((rule) => [rule.key, {}]),
    ["file-length", {}],
  ]);
  const text = writeSection(JSON.stringify(counts), LEGACY);

  test("writeSection replaces only its own keys", () => {
    expect(parseSection(text)).toStrictEqual(LEGACY);
    expect(Object.keys(JSON.parse(text))).toStrictEqual([
      ...Object.keys(counts),
      "config-suppressions",
      "config-suppressions-unreviewed",
    ]);
  });

  test("the quality ratchet ignores the config-suppressions keys", () => {
    expect(parseBaseline(text)).toStrictEqual(counts);
  });
});
