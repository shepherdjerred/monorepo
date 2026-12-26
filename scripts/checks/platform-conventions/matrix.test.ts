import { expect, test } from "vitest";
import { isHosted, type WorkloadClass } from "./matrix.ts";

test.each([
  ["console", true],
  ["hosted-web", true],
  ["hosted-worker", true],
  ["static-site", false],
  ["native-app", false],
  ["library", false],
] as const satisfies readonly (readonly [WorkloadClass, boolean])[])(
  "isHosted(%s) is %s",
  (workloadClass, hosted) => {
    expect(isHosted({ workspace: "packages/example", workloadClass })).toBe(
      hosted,
    );
  },
);
