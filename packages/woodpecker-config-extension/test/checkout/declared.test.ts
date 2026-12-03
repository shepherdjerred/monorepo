import { expect, test } from "vitest";
import { assertDeclaredCheckout } from "#src/checkout/declared.ts";

// Pipeline #21090: Woodpecker started at main's tip and the coordinator
// declared the newest verified main commit, which the clone checked out.
const TIP = "e8471e9e22be34c8d2ee8ff2166005330f09cd86";
const VERIFIED = "133b0528fd1a25ca4e5c4c9bd698f15f69eb79d8";
const OTHER = "f".repeat(40);

test("a clone may check out the commit Woodpecker started", () => {
  expect(() =>
    assertDeclaredCheckout(TIP, { CI_COMMIT_SHA: TIP }),
  ).not.toThrow();
});

test.each(["CI_MAINTENANCE_SOURCE", "CI_EXTENDED_SOURCE"])(
  "a clone may check out the source a signed request declared in %s",
  (variable) => {
    expect(() =>
      assertDeclaredCheckout(VERIFIED, {
        CI_COMMIT_SHA: TIP,
        [variable]: VERIFIED,
      }),
    ).not.toThrow();
  },
);

test("an undeclared commit fails the clone instead of building it under the tip's name", () => {
  expect(() =>
    assertDeclaredCheckout(VERIFIED, { CI_COMMIT_SHA: TIP }),
  ).toThrow(`neither CI_COMMIT_SHA ${TIP} nor a declared request source`);
  expect(() =>
    assertDeclaredCheckout(OTHER, {
      CI_COMMIT_SHA: TIP,
      CI_MAINTENANCE_SOURCE: VERIFIED,
      CI_EXTENDED_SOURCE: VERIFIED,
    }),
  ).toThrow("neither");
  // Another variable naming the commit is not a declaration.
  expect(() =>
    assertDeclaredCheckout(VERIFIED, {
      CI_COMMIT_SHA: TIP,
      CI_PREV_COMMIT_SHA: VERIFIED,
    }),
  ).toThrow("neither");
});

test("a clone without Woodpecker's commit identity fails", () => {
  for (const environment of [{}, { CI_COMMIT_SHA: "" }])
    expect(() => assertDeclaredCheckout(TIP, environment)).toThrow(
      "requires Woodpecker's CI_COMMIT_SHA",
    );
});
