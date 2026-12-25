import { expect, test } from "vitest";
import { assertRefreshPinPresence } from "./refresh-ci-images-core.ts";

test("maintenance requires both committed pin files", () => {
  expect(() => assertRefreshPinPresence("ci-base", true, true)).not.toThrow();
  for (const [state, digest] of [
    [false, false],
    [true, false],
    [false, true],
  ] as const)
    expect(() => assertRefreshPinPresence("ci-base", state, digest)).toThrow(
      "incomplete or missing committed image pin",
    );
});
