import { expect, test } from "vitest";
import { z } from "zod";
import knownUsers from "./known-users.json";

const KnownUserSchema = z.strictObject({
  username: z.string().regex(/^[\w-]{2,15}$/u),
  tag: z.string().min(1).max(24),
  about: z.string().min(1).max(140).endsWith("."),
  source: z.url({ protocol: /^https$/u }),
});

test("known users are complete, unique, and sorted", () => {
  const users = z.array(KnownUserSchema).parse(knownUsers);
  const names = users.map((user) => user.username.toLowerCase());
  expect(new Set(names).size).toBe(names.length);
  expect(names).toEqual(names.toSorted());
});
