import { describe, expect, test } from "vitest";

import { validateManifestStructure } from "./check-script-migrations.ts";

describe("validateManifestStructure", () => {
  test("accepts retained shell contracts", () => {
    expect(
      validateManifestStructure([
        {
          source: "bootstrap.sh",
          disposition: "retain",
          reason: "Installs Bun",
        },
        {
          source: "ci/scripts/toolchain.sh",
          disposition: "retain",
          reason: "Sourced bootstrap exports environment variables",
        },
      ]),
    ).toEqual([]);
  });

  test("rejects duplicate retained sources", () => {
    expect(
      validateManifestStructure([
        {
          source: "bootstrap.sh",
          disposition: "retain",
          reason: "Installs Bun",
        },
        {
          source: "bootstrap.sh",
          disposition: "retain",
          reason: "Duplicate entry",
        },
      ]),
    ).toEqual(["duplicate manifest source: bootstrap.sh"]);
  });
});
