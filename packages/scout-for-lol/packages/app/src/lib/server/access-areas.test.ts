import { P } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import { hasArea, mayChange, toggleArea } from "./access-areas.ts";

describe("what someone can manage", () => {
  test("an area adds its permissions and takes only its own away", () => {
    const both = toggleArea(toggleArea([], "players"), "reports");
    expect(hasArea(both, "players")).toBe(true);
    const reports = toggleArea(both, "players");
    expect(hasArea(reports, "players")).toBe(false);
    expect(hasArea(reports, "reports")).toBe(true);
  });

  test("everything can be taken apart or cleared", () => {
    const all = toggleArea([], "everything");
    expect(hasArea(toggleArea(all, "access"), "players")).toBe(true);
    expect(toggleArea(all, "everything")).toEqual([]);
  });

  test("only gives what the viewer holds and keeps what they can't revoke", () => {
    const read = P("reports", "read");
    const create = P("reports", "create");
    expect(
      mayChange({
        selected: [],
        next: [create],
        canAdd: () => false,
        locked: [],
      }),
    ).toBe(false);
    expect(
      mayChange({
        selected: [read],
        next: [],
        canAdd: () => true,
        locked: [read],
      }),
    ).toBe(false);
  });
});
