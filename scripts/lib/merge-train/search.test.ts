import { describe, expect, test } from "vitest";
import { findCulprits, type SearchInput } from "./search.ts";

type Setup = {
  readonly members: readonly number[];
  /** Whether a gate passes on main plus these members. */
  readonly passes: (gate: string, members: readonly number[]) => boolean;
  readonly gates?: readonly string[];
  readonly conflicts?: (staged: readonly number[], member: number) => boolean;
  readonly limit?: number;
};

const parse = (commit: string): number[] =>
  commit === "" ? [] : commit.split(",").map(Number);

/** Commits are the member lists themselves, so a probe can be checked. */
async function search(setup: Setup) {
  const probes: string[] = [];
  let running = 0;
  let mostAtOnce = 0;
  const input: SearchInput<number> = {
    main: "",
    members: setup.members,
    failures: new Map(
      (setup.gates ?? ["gate"]).map((gate) => [gate, `${gate} on all`]),
    ),
    width: 3,
    merge: (staged, member) =>
      Promise.resolve(
        setup.conflicts?.(parse(staged), member) === true
          ? undefined
          : [...parse(staged), member].join(","),
      ),
    probe: async (gate, commit, members) => {
      expect(parse(commit)).toEqual(members);
      probes.push(`${gate}:${commit}`);
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      await Promise.resolve();
      running -= 1;
      return {
        passed: setup.passes(gate, members),
        output: `${gate} on ${commit}`,
      };
    },
    mayContinue: () => probes.length < (setup.limit ?? Infinity),
  };
  const result = await findCulprits(input);
  return {
    ...result,
    named: result.culprits.map(({ member, gate }) => [member, gate]),
    probes,
    mostAtOnce,
  };
}

const upTo = (count: number): number[] =>
  Array.from({ length: count }, (_, index) => index + 1);

const withoutSecond = (_gate: string, members: readonly number[]): boolean =>
  !members.includes(2);

describe("findCulprits", () => {
  test("names each possible culprit of trains of every size", async () => {
    for (const count of [1, 2, 3, 4, 7, 15, 25]) {
      for (const guilty of upTo(count)) {
        const found = await search({
          members: upTo(count),
          passes: (_gate, members) => !members.includes(guilty),
        });
        expect(found.named).toEqual([[guilty, "gate"]]);
        expect(found.settled).toBe(true);
        expect(found.mostAtOnce).toBeLessThanOrEqual(3);
        expect(new Set(found.probes).size).toBe(found.probes.length);
      }
    }
  });

  test("takes at most three rounds and a last check for 25 members", async () => {
    const found = await search({
      members: upTo(25),
      passes: (_gate, members) => !members.includes(20),
    });
    expect(found.probes.length).toBeLessThanOrEqual(10);
  });

  test("blames only the member that crosses a shared limit", async () => {
    // Each adds one; the limit is three. The fourth and fifth cross it.
    const found = await search({
      members: upTo(5),
      passes: (_gate, members) => members.length <= 3,
    });
    expect(found.named).toEqual([
      [4, "gate"],
      [5, "gate"],
    ]);
  });

  test("blames nobody when main fails alone, and still checks other gates", async () => {
    const found = await search({
      members: upTo(4),
      gates: ["red", "gate"],
      passes: (gate, members) => gate === "gate" && !members.includes(3),
    });
    expect(found.failingOnMain).toEqual(["red"]);
    expect(found.named).toEqual([[3, "gate"]]);
  });

  test("does not blame a second member for what the first one broke", async () => {
    const found = await search({
      members: upTo(4),
      gates: ["one", "two"],
      passes: (_gate, members) => !members.includes(2),
    });
    expect(found.named).toEqual([[2, "one"]]);
    expect(found.settled).toBe(true);
  });

  test("names every member when all are guilty", async () => {
    const found = await search({
      members: upTo(3),
      passes: (_gate, members) => members.length === 0,
    });
    expect(found.named.map(([member]) => member)).toEqual([1, 2, 3]);
    expect(found.settled).toBe(true);
  });

  test("keeps a proven culprit when the rest conflict or time runs out", async () => {
    const passes = withoutSecond;
    const conflicted = await search({
      members: upTo(3),
      passes,
      conflicts: (staged, member) => member === 3 && !staged.includes(2),
    });
    expect(conflicted.named).toEqual([[2, "gate"]]);
    expect(conflicted.settled).toBe(false);
    const late = await search({ members: upTo(3), passes, limit: 3 });
    expect(late.named).toEqual([[2, "gate"]]);
    expect(late.settled).toBe(false);
    const never = await search({ members: upTo(3), passes, limit: 0 });
    expect(never.named).toEqual([]);
  });

  test("reports what the gate printed on the smallest failing set", async () => {
    const { culprits } = await search({
      members: upTo(9),
      passes: (_gate, members) => !members.includes(5),
    });
    expect(culprits[0]?.output).toBe("gate on 1,2,3,4,5");
  });
});
