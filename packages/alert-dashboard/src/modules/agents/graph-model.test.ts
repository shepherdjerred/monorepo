import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import { describe, expect, it } from "vitest";
import {
  makeEmptyAgentList,
  makeTestAgent,
  makeTestPrLink,
} from "#test-fixtures/agent-fixtures";
import { agentsGraphSearch } from "./api.ts";
import { layoutGraph } from "./graph-layout.ts";
import { buildGraphRows, selectedRow } from "./graph-model.ts";

const root = makeTestAgent({
  id: "root",
  key: "codex:root",
  name: "Coordinator",
});
const child = makeTestAgent({
  id: "child",
  key: "codex:child",
  name: "Worker",
  parentKey: root.key,
  metadata: { branch: "topic" },
});
const active: MergeStatus = {
  id: "MB-100",
  attempt: 1,
  revision: 2,
  mode: "atomic",
  members: [101, 102, 103].map((pr) => ({ pr, headSha: "f".repeat(40) })),
  prepared: null,
  githubRequestId: null,
  state: "checking",
  needsAction: false,
  terminal: false,
  reason: null,
  commits: [],
  queuePosition: 1,
  createdAt: child.createdAt,
  updatedAt: child.updatedAt,
};
const inputs = {
  fleet: makeEmptyAgentList([root, child]),
  neighborhood: undefined,
  links: [makeTestPrLink({ id: "a", pr: 102, agent: child })],
  batches: [active],
  trains: [],
  open: [],
  search: {},
};

describe("Agents graph", () => {
  it("parses queue selections and discards invalid route fields independently", () => {
    expect(
      agentsGraphSearch({
        agent: child.key,
        mode: "focus",
        pr: "102",
        batch: "MB-100",
        view: "timeline",
      }),
    ).toEqual({
      agent: child.key,
      mode: "focus",
      pr: 102,
      batch: "MB-100",
      view: "timeline",
    });
    expect(
      agentsGraphSearch({
        pr: "0",
        mode: "new",
        batch: "MT-42",
        agent: "invalid",
        view: "map",
      }),
    ).toEqual({
      pr: undefined,
      mode: undefined,
      batch: undefined,
      agent: undefined,
      view: "map",
    });
  });
  it("traces a live child to its actual parent and adjacent stack members", () => {
    const rows = buildGraphRows(inputs);
    const selected = selectedRow(rows, {});
    expect(selected?.agent.key).toBe(child.key);
    if (!selected) throw new Error("Expected selected agent");
    const fleet = layoutGraph(rows, selected, "fleet", undefined);
    expect(
      fleet.edges.find((edge) => edge.selected && edge.to.kind === "Agent")
        ?.from.title,
    ).toBe(root.name);
    const focus = layoutGraph(rows, selected, "focus", undefined);
    expect(focus.nodes.map((node) => node.title)).toEqual(
      expect.arrayContaining(["topic", "#101", "#102", "#103"]),
    );
    expect(
      focus.nodes.find((node) => node.kind === "Required first")?.dependency,
    ).toBe(101);
    expect(
      focus.nodes.find((node) => node.kind === "Depends on this")?.dependency,
    ).toBe(103);
    const hosts = layoutGraph(rows, selected, "machines", undefined);
    expect(hosts.nodes.filter((node) => node.kind === "Machine")).toHaveLength(
      1,
    );
  });
  it("keeps active work ahead of historical results unless an exact batch is selected", () => {
    const previous: MergeStatus = {
      ...active,
      id: "MB-99",
      state: "cancelled",
      terminal: true,
    };
    const query = { ...inputs, batches: [previous, active] };
    expect(selectedRow(buildGraphRows(query), {})?.pull?.batch?.id).toBe(
      active.id,
    );
    expect(
      selectedRow(
        buildGraphRows({ ...query, search: { pr: 102, batch: previous.id } }),
        {},
      )?.pull?.batch?.id,
    ).toBe(previous.id);
  });
  it("never connects outside repositories or released claims by PR number", () => {
    const link = inputs.links[0];
    if (!link) throw new Error("Missing PR fixture");
    const rows = buildGraphRows({
      ...inputs,
      links: [
        { ...link, refId: "org/other#102" },
        { ...link, status: "released" },
      ],
    });
    expect(rows.flatMap((row) => row.pulls)).toEqual([]);
  });
});
