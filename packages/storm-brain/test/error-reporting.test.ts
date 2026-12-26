import { expect, test } from "vitest";
import { createBrainErrorOptions } from "#src/error-reporting.ts";

test("reports keep the message and flow under the given environment", () => {
  const { environment, beforeSend } = createBrainErrorOptions("beta");
  expect(environment).toBe("beta");
  expect(
    beforeSend?.(
      {
        type: undefined,
        tags: { flow: "welcome" },
        exception: { values: [{ type: "Error", value: "model timed out" }] },
      },
      {},
    ),
  ).toMatchObject({
    tags: { flow: "welcome" },
    exception: { values: [{ type: "Error", value: "model timed out" }] },
  });
});
