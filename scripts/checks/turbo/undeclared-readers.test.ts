import { describe, expect, test } from "vitest";

import {
  findUndeclaredReads,
  type KnownRead,
  parseKnownReads,
  type SelectionModel,
  type TaskInputs,
  undeclaredReadErrors,
} from "./undeclared-readers.ts";

const WORKSPACES = [
  { name: "//", directory: "" },
  { name: "reader", directory: "packages/reader" },
  { name: "owner", directory: "packages/owner" },
  { name: "parent", directory: "packages/parent" },
  { name: "nested", directory: "packages/parent/src/nested" },
];

/** `<package>#test` with the inputs it declares and the files they match. */
function task(
  name: string,
  declared: readonly string[],
  files: readonly string[],
): TaskInputs {
  return {
    taskId: `${name}#test`,
    package: name,
    directory:
      WORKSPACES.find((workspace) => workspace.name === name)?.directory ?? "",
    command: "vitest run",
    declared,
    files,
  };
}

function model(
  tasks: readonly TaskInputs[],
  options: {
    readonly dependencies?: Readonly<Record<string, readonly string[]>>;
    readonly selects?: SelectionModel["selects"];
  } = {},
): SelectionModel {
  return {
    workspaces: WORKSPACES,
    tasks,
    // Turbo reports the root package as a dependency of every workspace.
    dependencies: new Map(
      WORKSPACES.map(({ name }) => [
        name,
        new Set(["//", ...(options.dependencies?.[name] ?? [])]),
      ]),
    ),
    isGlobal: (file) => file === "packages/owner/tsconfig.base.json",
    selects: options.selects ?? (() => false),
  };
}

/** What the check reports, as "reader input". */
function reads(selection: SelectionModel): string[] {
  return findUndeclaredReads(selection).map(
    ({ reader, input }) => `${reader} ${input}`,
  );
}

const CARGO = "packages/owner/Cargo.toml";
const READER = task("reader", ["packages/*/Cargo.toml"], [CARGO]);

describe("undeclared reads", () => {
  test("reports an input that matches a file of a workspace the reader does not depend on", () => {
    expect(findUndeclaredReads(model([READER]))).toEqual([
      {
        reader: "reader",
        input: "packages/*/Cargo.toml",
        tasks: ["test"],
        owners: ["owner"],
        example: CARGO,
      },
    ]);
  });

  test("accepts a file of a workspace the reader depends on", () => {
    expect(
      reads(model([READER], { dependencies: { reader: ["owner"] } })),
    ).toEqual([]);
  });

  test("does not accept a dependency in the other direction", () => {
    expect(
      reads(model([READER], { dependencies: { owner: ["reader"] } })),
    ).toHaveLength(1);
  });

  test("accepts only the reader and file that verify's filters select", () => {
    const selected = (reader: string, file: string) =>
      reader === "reader" && file === CARGO;
    const other = task("nested", [CARGO], [CARGO]);
    expect(reads(model([READER, other], { selects: selected }))).toEqual([
      `nested ${CARGO}`,
    ]);
  });

  test("attributes a nested workspace's file to it, not to its parent", () => {
    const file = "packages/parent/src/nested/main.ts";
    const parent = task("parent", [], ["packages/parent/index.ts", file]);
    const nested = task("nested", [], [file]);
    expect(reads(model([parent, nested]))).toEqual([
      "parent packages/parent/src/nested/",
    ]);
    // Depending on the parent does not cover the nested workspace.
    expect(
      reads(
        model([task("reader", [file], [file])], {
          dependencies: { reader: ["parent"] },
        }),
      ),
    ).toEqual([`reader ${file}`]);
  });

  test("reports a file outside every workspace, although Turbo lists the root package as a dependency", () => {
    const files = ["vitest.config.ts", "packages/unowned/src/lib.rs"];
    const selection = model([task("reader", files, files)]);
    expect(reads(selection)).toEqual([
      "reader packages/unowned/src/lib.rs",
      "reader vitest.config.ts",
    ]);
    expect(
      reads({ ...selection, selects: (_, file) => file === files[0] }),
    ).toEqual(["reader packages/unowned/src/lib.rs"]);
  });

  test("ignores global inputs, root tasks and tasks without a command", () => {
    const base = "packages/owner/tsconfig.base.json";
    expect(
      reads(
        model([
          task("reader", [base], [base]),
          { ...READER, taskId: "//#check", package: "//", directory: "" },
          { ...READER, command: "<NONEXISTENT>" },
        ]),
      ),
    ).toEqual([]);
  });

  test("refuses a file that no declared input explains", () => {
    expect(() =>
      findUndeclaredReads(model([task("reader", ["packages/x"], [CARGO])])),
    ).toThrow("which no input of it names");
  });
});

describe("the list of known reads", () => {
  const entry: KnownRead = { reader: "reader", input: "packages/*/Cargo.toml" };
  const found = findUndeclaredReads(model([READER]));

  test("fails a read that is not listed", () => {
    expect(undeclaredReadErrors(found, [], [])).toEqual([
      `reader (test) hashes packages/*/Cargo.toml, owned by owner, which it does not depend on: a change to only ${CARGO} does not run it`,
    ]);
  });

  test("says that a file is outside every workspace, not that `//` owns it", () => {
    const owned = "packages/owner/vitest.config.ts";
    const root = findUndeclaredReads(
      model([task("reader", ["vitest.config.ts"], ["vitest.config.ts"])]),
    );
    expect(undeclaredReadErrors(root, [], [])).toEqual([
      "reader (test) hashes vitest.config.ts, which is outside every workspace: a change to only vitest.config.ts does not run it",
    ]);
    const both = findUndeclaredReads(
      model([
        task("reader", ["**/vitest.config.ts"], ["vitest.config.ts", owned]),
      ]),
    );
    expect(undeclaredReadErrors(both, [], [])).toEqual([
      expect.stringContaining("owned by owner, which it does not depend on"),
    ]);
  });

  test("accepts a listed read, also in the change that adds the list", () => {
    expect(undeclaredReadErrors(found, [entry], [entry])).toEqual([]);
    expect(undeclaredReadErrors(found, [entry], undefined)).toEqual([]);
  });

  test("fails an entry that no longer applies", () => {
    expect(undeclaredReadErrors([], [entry], [entry])).toEqual([
      expect.stringContaining("stale: reader packages/*/Cargo.toml"),
    ]);
  });

  test("fails an entry that the change base did not have", () => {
    expect(undeclaredReadErrors(found, [entry], [])).toEqual([
      expect.stringContaining("the list only shrinks"),
    ]);
  });

  test("fails a repeated entry", () => {
    expect(undeclaredReadErrors(found, [entry, entry], [entry])).toEqual([
      expect.stringContaining("is listed twice"),
    ]);
  });

  test("requires a reason", () => {
    const listed = { reader: "reader", inputs: ["a"] };
    expect(() =>
      parseKnownReads(JSON.stringify({ reads: [{ ...listed, reason: "" }] })),
    ).toThrow();
    const reason = "the test reads this file";
    expect(
      parseKnownReads(JSON.stringify({ reads: [{ ...listed, reason }] })),
    ).toEqual([{ reader: "reader", input: "a" }]);
  });
});
