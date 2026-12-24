import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createBranchFixture, type BranchFixture } from "./branch-fixture.ts";

describe("a receipt after a rebase", () => {
  let branch: BranchFixture;

  beforeEach(async () => {
    branch = await createBranchFixture();
  });

  afterEach(async () => {
    await branch.fixture.remove();
  });

  test("a rebase onto a main that changed unrelated workspaces keeps the receipt", async () => {
    await branch.verifiedAlphaChange();
    const before = branch.fixture.git("rev-parse", "HEAD^{tree}");
    await branch.rebaseOnto("pkgs/docs/index.ts", "export const docs = 2;\n");
    await branch.rebaseOnto("pkgs/beta/index.ts", "export const beta = 2;\n");
    expect(branch.fixture.git("rev-parse", "HEAD^{tree}")).not.toBe(before);
    const { code, output } = await branch.check();
    expect(code).toBe(0);
    expect(output).toContain("covers alpha#test:extended");
  });

  test.each([
    ["a dependency workspace", "pkgs/lib/index.ts"],
    ["the workspace itself", "pkgs/alpha/other.ts"],
    ["a global input", "tsconfig.base.json"],
  ])("a rebase onto a change to %s voids the receipt", async (_, file) => {
    await branch.verifiedAlphaChange();
    await branch.rebaseOnto(file, "changed on main\n");
    const { code, output } = await branch.check();
    expect(code).toBe(1);
    expect(output).toContain("not covered: alpha#test:extended");
    expect(output).toContain("inputs changed since the run");
  });

  test("a receipt can be void for one task and still cover another", async () => {
    await branch.fixture.put(
      "pkgs/alpha/index.ts",
      "export const alpha = 2;\n",
    );
    await branch.fixture.put("pkgs/beta/index.ts", "export const beta = 2;\n");
    branch.fixture.commit("feat(alpha): change both");
    branch.amend(
      await branch.receiptFor(["alpha#test:extended", "beta#test:extended"]),
    );
    await branch.rebaseOnto("pkgs/lib/index.ts", "export const lib = 2;\n");
    const { code, output } = await branch.check();
    expect(code).toBe(1);
    expect(output).toContain("not covered: alpha#test:extended");
    expect(output).toContain("covers beta#test:extended");
    branch.amend(await branch.receiptFor(["alpha#test:extended"]));
    const rerun = await branch.check();
    expect(rerun.code).toBe(0);
  });
});
