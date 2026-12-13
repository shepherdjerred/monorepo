import { describe, expect, test } from "vitest";
import { CategoryFileSchema, CommandFileSchema } from "./command-schema.ts";

const player = {
  name: "home",
  aliases: ["h"],
  category: "travel",
  page: "travel",
  audience: "player",
  summary: "Teleport to a saved home.",
  usage: [{ syntax: "/home [name]", does: "Go to a home." }],
};

const parses = (entry: Record<string, unknown>): boolean =>
  CommandFileSchema.safeParse({ commands: [entry] }).success;

const parsesCategory = (entry: Record<string, unknown>): boolean =>
  CategoryFileSchema.safeParse({ categories: [entry] }).success;

describe("CommandFileSchema", () => {
  test("accepts a player entry, and a staff entry without a page", () => {
    expect(parses(player)).toBe(true);
    const { page: _page, ...staff } = player;
    expect(parses({ ...staff, category: "staff", audience: "staff" })).toBe(
      true,
    );
  });

  test("rejects unknown keys at every level", () => {
    expect(
      CommandFileSchema.safeParse({ commands: [], extra: 1 }).success,
    ).toBe(false);
    expect(parses({ ...player, description: "x" })).toBe(false);
    expect(
      parses({ ...player, usage: [{ syntax: "/home", does: "x", note: "y" }] }),
    ).toBe(false);
  });

  test("requires a page exactly for player commands", () => {
    const { page: _page, ...withoutPage } = player;
    expect(parses(withoutPage)).toBe(false);
    expect(parses({ ...player, audience: "staff" })).toBe(false);
  });

  test("mirrors the Java label, alias, usage and length rules", () => {
    expect(parses({ ...player, name: "Home" })).toBe(false);
    expect(parses({ ...player, aliases: ["home"] })).toBe(false);
    expect(parses({ ...player, aliases: ["h", "h"] })).toBe(false);
    expect(parses({ ...player, page: "Travel Page" })).toBe(false);
    expect(parses({ ...player, usage: [] })).toBe(false);
    expect(
      parses({ ...player, usage: [{ syntax: "/warp x", does: "x" }] }),
    ).toBe(false);
    expect(parses({ ...player, usage: [{ syntax: "/h", does: "x" }] })).toBe(
      true,
    );
    expect(parses({ ...player, summary: "x".repeat(101) })).toBe(false);
    expect(parses({ ...player, guide: ["a", "b", "c", "d", "e"] })).toBe(false);
  });
});

describe("CategoryFileSchema", () => {
  test("requires a page on every category except staff", () => {
    const category = { id: "travel", title: "Travel", summary: "Go places" };
    expect(parsesCategory({ ...category, page: "travel" })).toBe(true);
    expect(parsesCategory(category)).toBe(false);
    expect(parsesCategory({ ...category, id: "staff" })).toBe(true);
    expect(parsesCategory({ ...category, id: "staff", page: "travel" })).toBe(
      false,
    );
  });
});
