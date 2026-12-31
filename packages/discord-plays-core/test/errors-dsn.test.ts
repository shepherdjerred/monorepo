import { expect, test } from "vitest";
import { gameErrorsDsn } from "#src/observability/errors-dsn.ts";

const BAKED = "http://baked@errors.invalid/1";
const NEW = "http://new@errors.invalid/2";

test.each([
  ["unset", {}, BAKED],
  ["configured", { ERRORS_DSN: NEW }, NEW],
  ["blank disables reporting", { ERRORS_DSN: "" }, ""],
])("%s", (_name, env, expected) => {
  expect(gameErrorsDsn(BAKED, env)).toBe(expected);
});
