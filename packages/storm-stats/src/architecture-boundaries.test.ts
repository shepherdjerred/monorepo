import path from "node:path";
import { assertArchitectureFixtures } from "@shepherdjerred/architecture";
import { describe, it } from "vitest";
import architecture from "#architecture";

const packageRoot = path.resolve(import.meta.dir, "..");

describe("storm-stats architecture boundaries", () => {
  it("rejects a committed negative fixture for every declared boundary and owner", async () => {
    await assertArchitectureFixtures({
      packageRoot,
      definition: architecture,
    });
  });
});
