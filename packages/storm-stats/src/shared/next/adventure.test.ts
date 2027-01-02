import { expect, test } from "vitest";
import { AdventurePlayerSchema, UnlockSchema } from "./adventure.ts";

const player = {
  uuid: "a0000000-0000-4000-8000-000000000001",
  name: "Sample_Ada",
  skinHash: null,
};
const unlock = {
  id: "one",
  at: "2026-12-30T21:39:00.000Z",
  player,
  tab: "a_survival",
  title: "Sample unlock",
  more: 0,
};

test("a player id and a time must be real ones", () => {
  expect(UnlockSchema.safeParse(unlock).success).toBe(true);
  expect(UnlockSchema.safeParse({ ...unlock, at: "yesterday" }).success).toBe(
    false,
  );
  expect(
    AdventurePlayerSchema.safeParse({ ...player, uuid: "../staff" }).success,
  ).toBe(false);
});
