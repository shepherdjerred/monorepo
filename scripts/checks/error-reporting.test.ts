import { describe, expect, test } from "vitest";
import {
  checkErrorReporting,
  hostedFirstPartyServices,
  inventoryFindings,
} from "./error-reporting.ts";

describe("error reporting inventory", () => {
  test("selects active hosted artifacts, excluding infrastructure plans", () => {
    expect(
      hostedFirstPartyServices({
        services: [
          {
            id: "notes",
            lifecycle: "active",
            components: [{ name: "image:notes", producer: "first-party" }],
          },
          {
            id: "tofu-dns",
            lifecycle: "active",
            components: [{ name: "archive:dns", producer: "first-party" }],
          },
          {
            id: "draft",
            lifecycle: "active",
            components: [{ name: "image:draft", producer: "first-party" }],
          },
          {
            id: "upstream",
            lifecycle: "active",
            components: [{ name: "image:upstream", producer: "acquisition" }],
          },
          {
            id: "consumer",
            lifecycle: "active",
            components: [{ name: "image:worker", producer: "reference" }],
          },
        ],
        environments: [
          { id: "notes/prod" },
          { id: "tofu-dns/prod" },
          { id: "upstream/prod" },
          { id: "consumer/prod" },
        ],
      }),
    ).toEqual(["notes", "consumer"]);
  });

  test("reports missing and stale declarations, unconfigured services, unknown projects and missing sources", () => {
    expect(
      inventoryFindings(
        ["notes", "gap", "bad", "unclassified"],
        {
          notes: {
            kind: "project",
            project: "notes",
            source: "packages/notes/src/notes.ts",
          },
          gap: { kind: "gap" },
          bad: {
            kind: "project",
            project: "absent",
            source: "packages/bad/src/missing.ts",
          },
          stale: { kind: "excluded", reason: "upstream" },
        },
        new Set(["notes"]),
        (source) => source === "packages/notes/src/notes.ts",
      ),
    ).toEqual({
      errors: [
        "bad: unknown Errors project absent",
        "bad: missing reporting source packages/bad/src/missing.ts",
        "unclassified: missing inventory declaration",
        "stale: stale inventory declaration",
      ],
      gaps: [
        "notes: other components not audited",
        "gap: reporting path not established",
        "bad: other components not audited",
      ],
    });
  });

  test("reports gaps per component without treating one configured path as complete coverage", () => {
    const result = inventoryFindings(
      ["example"],
      {
        example: {
          kind: "components",
          components: {
            server: {
              kind: "project",
              project: "example",
              source: "packages/example/src/index.ts",
            },
            browser: { kind: "gap" },
          },
        },
      },
      new Set(["example"]),
      () => true,
    );
    expect(result).toEqual({
      errors: [],
      gaps: ["example/browser: reporting path not established"],
    });
  });

  test("rejects references outside the source glob hashed by CI", () => {
    const result = inventoryFindings(
      ["example"],
      {
        example: {
          kind: "project",
          project: "example",
          source: "packages/other/../secret",
        },
      },
      new Set(["example"]),
      () => true,
    );
    expect(result.errors).toEqual([
      "example: reporting source must be within packages/**/src",
    ]);
  });

  test("classifies every currently registered hosted service", async () => {
    const result = await checkErrorReporting();
    expect(result.count).toBeGreaterThan(30);
    expect(result.errors).toEqual([]);
    // A declaration is not evidence of successful delivery. The standalone
    // check with --strict also exits nonzero for every known gap.
  });

  test("tracks temporal-workers workflow-task-failures as source-configured without claiming live verification", async () => {
    const result = await checkErrorReporting();
    expect(result.gaps).not.toContain(
      "temporal-workers/workflow-task-failures: reporting path not established",
    );
    expect(
      result.gaps.some((gap) =>
        gap.startsWith(
          "temporal-workers/workflow-task-failures-live: unverified",
        ),
      ),
    ).toBe(true);
  });
});
