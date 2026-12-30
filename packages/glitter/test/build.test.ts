import { describe, expect, test } from "vitest";
import { loadSyntheticGlitterGraph } from "@shepherdjerred/glitter-context/fixtures";
import { assignParallelOffsets } from "#public/link-layout.js";

describe("Glitter relationship graph data", () => {
  test("renders only the current relationship for a pair with history", async () => {
    const graph = await loadSyntheticGlitterGraph();
    const history = graph.getRelationshipHistory("alice", "bob");
    expect(history.map((event) => event.label)).toEqual([
      "Roommates",
      "Neighbors",
    ]);
    expect(
      graph.currentRelationships.filter(
        (event) => event.sourceId === "alice" && event.targetId === "bob",
      ),
    ).toHaveLength(1);
    expect(
      graph.currentRelationships.find(
        (event) => event.sourceId === "alice" && event.targetId === "bob",
      )?.label,
    ).toBe("Neighbors");
  });

  test("keeps isolated people in the static graph context", async () => {
    const graph = await loadSyntheticGlitterGraph();
    expect(graph.people.map((person) => person.id)).toEqual(
      expect.arrayContaining(["alice", "bob", "charlie", "group-example"]),
    );
  });

  test("separates parallel links with opposite directions", () => {
    const links = [
      { source: "alice", target: "bob", parallelOffset: 0 },
      { source: "bob", target: "alice", parallelOffset: 0 },
    ];

    assignParallelOffsets(links);

    expect(links.map((link) => link.parallelOffset)).toEqual([-0.5, -0.5]);
  });
});
