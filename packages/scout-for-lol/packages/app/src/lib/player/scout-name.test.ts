import { describe, expect, test } from "vitest";
import { nameFollowingRiotId } from "./scout-name.ts";

describe("Name in Scout", () => {
  test("follows the Riot ID as it is typed", () => {
    expect(nameFollowingRiotId("", "", "S")).toBe("S");
    expect(nameFollowingRiotId("Sabl", "Sabl", "Sable#NA1")).toBe("Sable");
  });

  test("keeps a name the person typed", () => {
    expect(nameFollowingRiotId("Sam", "Sable#NA1", "Vesper#NA1")).toBe("Sam");
  });
});
