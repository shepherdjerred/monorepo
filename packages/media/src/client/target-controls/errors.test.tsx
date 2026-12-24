import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "#client/api.ts";
import { CommandError, commandNeedsReview } from "./errors.tsx";

test("asks the user to review a genuine version conflict", () => {
  const error = new ApiError("version_conflict", "Title version changed", 409);
  expect(commandNeedsReview(error)).toBe(true);
  expect(
    renderToStaticMarkup(<CommandError error={error} review={vi.fn()} />),
  ).toContain("Review latest details");
});
