import { expect, test } from "vitest";
import { gameErrorsDsn } from "#src/observability/errors-dsn.ts";

const BAKED = "http://baked@errors.invalid/1";
const NEW = "http://new@errors.invalid/2";
const OLD = "http://old@errors.invalid/3";

test.each([
  ["neither", {}, BAKED],
  ["new only", { ERRORS_DSN: NEW }, NEW],
  ["old only", { BUGSINK_DSN: OLD }, OLD],
  ["both", { ERRORS_DSN: NEW, BUGSINK_DSN: OLD }, NEW],
  ["blank new, old set", { ERRORS_DSN: "", BUGSINK_DSN: OLD }, OLD],
  ["blank new only", { ERRORS_DSN: "" }, ""],
  ["blank old only", { BUGSINK_DSN: "" }, ""],
])("%s", (_name, env, expected) => {
  expect(gameErrorsDsn(BAKED, env)).toBe(expected);
});
