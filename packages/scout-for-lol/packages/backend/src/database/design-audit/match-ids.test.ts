import { describe, expect, test } from "vitest";
import {
  AUDIT_MATCH_BLOCK_SIZE,
  AUDIT_MATCH_BLOCKS,
  auditMatchId,
} from "#src/database/design-audit/match-ids.ts";
import { DESIGN_AUDIT_STORY_MATCH_ID } from "#src/database/design-audit-story-fixture.ts";

describe("design-audit match ids", () => {
  test("every fixture's block is disjoint from every other", () => {
    const blocks = Object.entries(AUDIT_MATCH_BLOCKS).toSorted(
      (left, right) => left[1] - right[1],
    );
    for (const [index, [name, start]] of blocks.entries()) {
      const next = blocks[index + 1];
      if (next === undefined) continue;
      expect(
        start + AUDIT_MATCH_BLOCK_SIZE,
        `${name} overlaps ${next[0]}`,
      ).toBeLessThanOrEqual(next[1]);
    }
  });

  test("an id stays inside its fixture's block", () => {
    expect(auditMatchId("home", 0)).toBe("NA1_9480000000");
    expect(auditMatchId("compare", 2)).toBe("NA1_9490000002");
    expect(() => auditMatchId("home", AUDIT_MATCH_BLOCK_SIZE)).toThrow(
      "outside its block",
    );
    expect(() => auditMatchId("home", -1)).toThrow("outside its block");
  });

  test("the fixtures' fixed ids sit in their own blocks", () => {
    expect(DESIGN_AUDIT_STORY_MATCH_ID).toBe(auditMatchId("story", 1));
    // The Home streak, the Server week, the Compare meetings and the Player
    // page's climb no longer describe the same matches.
    const ids = [
      ...Array.from({ length: 44 }, (_, index) =>
        auditMatchId("playerPage", index),
      ),
      ...Array.from({ length: 6 }, (_, index) => auditMatchId("home", index)),
      auditMatchId("home", 10),
      auditMatchId("home", 9999),
      ...Array.from({ length: 10 }, (_, index) =>
        auditMatchId("server", index + 1),
      ),
      ...Array.from({ length: 3 }, (_, index) =>
        auditMatchId("compare", index),
      ),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });
});
