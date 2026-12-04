import { expect, test } from "vitest";
import {
  assertRefreshPinPresence,
  REFRESH_CI_IMAGES,
} from "./refresh-ci-images-core.ts";

test("maintenance includes the verifier and permits only its initial unpinned build", () => {
  expect(REFRESH_CI_IMAGES).toContain("ci-image-refresh-verifier");
  expect(() =>
    assertRefreshPinPresence("ci-image-refresh-verifier", false, false),
  ).not.toThrow();
  expect(() => assertRefreshPinPresence("ci-base", false, false)).toThrow();
  expect(() =>
    assertRefreshPinPresence("ci-image-refresh-verifier", true, false),
  ).toThrow();
});
