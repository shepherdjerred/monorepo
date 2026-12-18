import { describe, expect, test } from "vitest";
import {
  checkTrace,
  findCitations,
  parseDefinitions,
  testTitles,
  type TraceFile,
  type TracedFile,
} from "./model-trace.ts";

const MODEL = [
  "# Model",
  "| G1  | Reproducibility | ... | D7 |",
  "| X1  | Decision | ... |",
  "- PC1. Backups exist.",
  "- D7. A lost executor ends in recovery.",
  "- C1. A service exists if declared.",
  "",
].join("\n");

const FILES: readonly TracedFile[] = [
  { path: "src/infrastructure/delivery.ts", text: "// Leases expire (D7).\n" },
  {
    path: "src/infrastructure/catalog/catalog.ts",
    text: "// (model C1, D7) declared services only\n",
  },
  {
    path: "src/infrastructure/hub/hub.ts",
    text: "export const hub = 1;\n",
  },
  {
    path: "src/infrastructure/hub/hub.test.ts",
    text: 'test("hub cites nothing in source (C1)", () => {});\n',
  },
  {
    path: "src/infrastructure/delivery.test.ts",
    text: 'describe("leases", () => { it("ends in recovery (D7)", () => {}); });\n',
  },
];

const TRACE: TraceFile = {
  version: 1,
  definedIds: 5,
  pending: ["hub"],
  exempt: {},
  untested: [],
};

function check(overrides: {
  trace?: Partial<TraceFile>;
  files?: readonly TracedFile[];
  modelText?: string;
}): readonly string[] {
  return checkTrace({
    modelText: overrides.modelText ?? MODEL,
    trace: { ...TRACE, ...overrides.trace },
    files: overrides.files ?? FILES,
  }).problems;
}

describe("model trace grammar", () => {
  test("reads list and table definitions in document order", () => {
    expect(parseDefinitions(MODEL)).toEqual({
      ids: ["G1", "X1", "PC1", "D7", "C1"],
      duplicates: [],
    });
  });

  test("counts bare, model and see citations of defined IDs only", () => {
    const defined = new Set(["D7", "C1", "E1"]);
    expect(
      findCitations(
        "(D7) (model C1, E1) (see C1/D7) (A9) (D7 and E1)",
        defined,
      ),
    ).toEqual({ cited: new Set(["D7", "C1", "E1"]), undefinedModelIds: [] });
  });

  test("reads titles of plain, modifier and each calls", () => {
    const text = [
      'test("plain (D7)", () => {});',
      "it.concurrent(`template (C1)`, () => {});",
      'test.each([[1]])("each %s (E1)", () => {});',
      'describe.sequential("suite", () => {});',
      'expect("not a title (D7)").toBe("x");',
    ].join("\n");
    expect(testTitles("a.test.ts", text)).toEqual([
      "plain (D7)",
      "template (C1)",
      "each %s (E1)",
      "suite",
    ]);
  });
});

describe("model trace check", () => {
  test("passes when the trace lists exactly today's gaps", () => {
    const result = checkTrace({ modelText: MODEL, trace: TRACE, files: FILES });
    expect(result.problems).toEqual([]);
    expect(result.summary).toEqual({
      definedIds: 5,
      citedInSource: 2,
      units: 3,
      uncitedUnits: ["hub"],
      invariants: 2,
      untested: [],
    });
  });

  test("T1 fails on a duplicate definition or a stale definedIds", () => {
    expect(check({ modelText: `${MODEL}- D7. Again.\n` })).toEqual([
      "T1 docs/model.md defines D7 more than once.",
    ]);
    expect(check({ trace: { definedIds: 4 } })).toEqual([
      'T1 docs/model-trace.json "definedIds" is 4, but docs/model.md defines 5 IDs. Update "definedIds" in the change that adds or removes a requirement.',
    ]);
  });

  test("T2 fails on a model citation of an undefined ID", () => {
    const files = [
      ...FILES,
      { path: "src/domain/rule.ts", text: "// (model D99)\n" },
    ];
    expect(check({ files })).toEqual([
      'T2 src/domain/rule.ts cites "(model D99)", which docs/model.md does not define. Fix the ID or define the requirement.',
    ]);
  });

  test("T3 fails on a new infrastructure directory that cites no requirement", () => {
    const files = [
      ...FILES,
      { path: "src/infrastructure/widgets/widgets.ts", text: "export {};\n" },
    ];
    expect(check({ files })).toEqual([
      'T3 src/infrastructure/widgets cites no requirement from docs/model.md. Cite the ID it implements in a comment, for example "(D7)", or add "widgets" to "exempt" in docs/model-trace.json with the reason it needs none.',
    ]);
  });

  test("T3 does not count a citation that only appears in a test", () => {
    expect(check({ trace: { pending: [] } })).toEqual([
      'T3 src/infrastructure/hub cites no requirement from docs/model.md. Cite the ID it implements in a comment, for example "(D7)", or add "hub" to "exempt" in docs/model-trace.json with the reason it needs none.',
    ]);
  });

  test("T3 accepts an exemption with a stated reason", () => {
    expect(
      check({
        trace: {
          pending: [],
          exempt: { hub: "Plain HTTP adapter for the Hub API; no model rule." },
        },
      }),
    ).toEqual([]);
  });

  test("T4 fails on a stale pending entry", () => {
    const files = FILES.map((file) =>
      file.path === "src/infrastructure/hub/hub.ts"
        ? { ...file, text: "// Declared services only (C1).\n" }
        : file,
    );
    expect(check({ files })).toEqual([
      'T4 src/infrastructure/hub now cites a requirement. Delete "hub" from "pending" in docs/model-trace.json.',
    ]);
    expect(check({ trace: { pending: ["hub", "gone"] } })).toEqual([
      'T4 docs/model-trace.json "pending" names "gone", which is not a directory under src/infrastructure/. Delete the entry.',
    ]);
  });

  test("T4 fails on a short exemption reason or a unit listed twice", () => {
    expect(check({ trace: { exempt: { hub: "adapter" } } })).toEqual([
      'T4 docs/model-trace.json "exempt" reason for "hub" must say in at least 20 characters why it implements no model rule.',
      'T4 docs/model-trace.json lists "hub" in both "pending" and "exempt"; keep one.',
    ]);
  });

  test("T6 fails on a new invariant with no titled test", () => {
    const modelText = `${MODEL}- E1. Effects are recorded.\n`;
    expect(check({ modelText, trace: { definedIds: 6 } })).toEqual([
      'T6 invariant E1 has no test titled with it. Name the test that proves it, for example test("... (E1)"), or add "E1" to "untested" in docs/model-trace.json.',
    ]);
    expect(
      check({ modelText, trace: { definedIds: 6, untested: ["E1"] } }),
    ).toEqual([]);
  });

  test("T6 fails on a stale untested entry", () => {
    expect(check({ trace: { untested: ["D7"] } })).toEqual([
      'T6 invariant D7 now has a test titled with it. Delete "D7" from "untested" in docs/model-trace.json.',
    ]);
    expect(check({ trace: { untested: ["G1", "Q9"] } })).toEqual([
      'T6 docs/model-trace.json "untested" names "G1", which is not an invariant ID in docs/model.md. Delete the entry.',
      'T6 docs/model-trace.json "untested" names "Q9", which is not an invariant ID in docs/model.md. Delete the entry.',
    ]);
  });
});
