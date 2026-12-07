import { describe, expect, test } from "vitest";
import {
  WorkerHostSpecificationSchema,
  workerHostSpecification,
} from "./worker-contract.ts";

describe("WorkerHostSpecificationSchema central dual-acceptance", () => {
  test("workerHostSpecification('central') stays on application 'temporal' in Phase 3a", () => {
    expect(workerHostSpecification("central").application).toBe("temporal");
  });

  test.each(["temporal", "temporal-workers"] as const)(
    "accepts central-workflows host specification with application %s",
    (application) => {
      const host = WorkerHostSpecificationSchema.parse({
        ...workerHostSpecification("central"),
        application,
      });
      expect(host.application).toBe(application);
    },
  );

  test("rejects foreign application names for central-workflows", () => {
    expect(
      WorkerHostSpecificationSchema.safeParse({
        ...workerHostSpecification("central"),
        application: "arcade",
      }).success,
    ).toBe(false);
  });
});
