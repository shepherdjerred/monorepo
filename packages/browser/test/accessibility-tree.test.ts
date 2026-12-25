import { describe, expect, it } from "vitest";
import {
  assignRefs,
  type AxNode,
  type ElementFacts,
  flattenTrees,
  MASKED_VALUE,
} from "#core/accessibility/tree.ts";

const FRAME = {
  frameId: "main",
  loaderId: "L",
  url: "https://fixture.example/",
  owner: null,
};

function node(
  id: number,
  role: string,
  name: string,
  { childIds = [], ...extra }: Partial<AxNode> = {},
): AxNode {
  return {
    nodeId: String(id),
    ignored: false,
    role: { value: role },
    name: { value: name },
    childIds,
    parentId: "0",
    backendDOMNodeId: id,
    ...extra,
  };
}

function facts(entries: Record<number, ElementFacts>) {
  return new Map(
    Object.entries(entries).map(([id, value]) => [Number(id), value]),
  );
}

describe("accessibility tree", () => {
  const { parentId: _parent, ...root } = node(1, "RootWebArea", "Page", {
    childIds: ["2", "5"],
  });
  const nodes: AxNode[] = [
    root,
    node(2, "generic", "", { childIds: ["3", "4"] }),
    node(3, "StaticText", "First", { childIds: ["9"] }),
    node(4, "button", "Go", {
      properties: [{ name: "disabled", value: { value: true } }],
    }),
    node(5, "textbox", "Password", {
      childIds: ["6"],
      value: { value: "hunter2" },
    }),
    node(6, "StaticText", "hunter2"),
    node(9, "InlineTextBox", "First"),
  ];
  const known = facts({
    3: { tag: "", sensitive: false },
    4: { tag: "button", sensitive: false },
    5: { tag: "input", sensitive: true },
  });
  const flatten = (scope: number | null, maxDepth?: number) =>
    flattenTrees({
      frames: [{ frame: FRAME, nodes }],
      facts: known,
      scope:
        scope === null
          ? null
          : { backendNodeId: scope, frameId: FRAME.frameId },
      maxDepth,
    });

  it("counts unlisted levels, keeps order, and hides what a password holds", () => {
    expect(
      flatten(null).map(({ role, name, depth, value }) => [
        depth,
        role,
        name,
        value,
      ]),
    ).toEqual([
      [0, "RootWebArea", "Page", undefined],
      [2, "StaticText", "First", undefined],
      [2, "button", "Go", undefined],
      [1, "textbox", "Password", MASKED_VALUE],
      [2, "StaticText", MASKED_VALUE, undefined],
    ]);
    expect(flatten(null)[2]).toMatchObject({ disabled: true, tag: "button" });
    // The scanner still reads what is masked, and it stays out of the result.
    expect(flatten(null)[3]?.scanText).toBe("Password hunter2");
  });

  it("restarts depth at a scope, and gives nothing for an unknown one", () => {
    expect(flatten(5).map((item) => item.depth)).toEqual([0, 1]);
    expect(flatten(5, 0)).toHaveLength(1);
    expect(flatten(77)).toEqual([]);
  });

  it("keeps an element's ref while only the latest refs resolve", () => {
    const refs = {
      loaderId: "L",
      epoch: "",
      nextRef: 0,
      assigned: new Map<number, string>(),
      current: new Map(),
    };
    const whole = assignRefs(refs, flatten(null));
    expect(JSON.stringify(whole)).not.toContain("hunter2");
    expect(whole.map((item) => item.ref)).toEqual([
      "e0",
      "e1",
      "e2",
      "e3",
      "e4",
    ]);
    const field = assignRefs(refs, flatten(5));
    expect(field.map((item) => item.ref)).toEqual(["e3", "e4"]);
    expect([...refs.current.keys()]).toEqual(["e3", "e4"]);
  });
});
