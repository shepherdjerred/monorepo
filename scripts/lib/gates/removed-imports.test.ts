import { expect, test } from "vitest";
import { applyHermeticGitEnv, createGitFixture } from "../test-git.ts";
import { removedImportTargets } from "./git.ts";
import { isQualityPath } from "../../checks/staged-package-quality.ts";

test("only checks surviving modules without references in their nearest workspace", async () => {
  const directory = "packages/home/src/cdk";
  const file = directory + "/src/collector.ts";
  const consumer = directory + "/src/agent.ts";
  const fixture = await createGitFixture({
    [file]: "export const packages = [];\n",
    [consumer]: [
      'import { packages } from "./collector.ts";',
      'import "./retained.tsx";',
      'import "./edited.ts";',
      'import "./generated/schema.ts";',
      'import "./missing.ts";',
    ].join("\n"),
    [directory + "/src/retained.tsx"]: "export {};\n",
    [directory + "/src/edited.ts"]: "export {};\n",
    [directory + "/src/generated/schema.ts"]: "export {};\n",
    [directory + "/src/other.ts"]: 'import "./retained.tsx";\n',
    "packages/home/index.ts": 'import "./collector.ts";\n',
  });
  const restore = applyHermeticGitEnv(fixture.root);
  try {
    fixture.git("config", "diff.noprefix", "true");
    const base = fixture.git("rev-parse", "HEAD");
    await fixture.put(consumer, "export {};\n");
    await fixture.put(
      directory + "/src/edited.ts",
      "export const edited = 1;\n",
    );
    fixture.commit("drop imports");
    const changed = fixture
      .git("diff", "--name-only", base, "HEAD")
      .split("\n");
    const workspaces = ["packages/home", directory].map((root) => ({
      directory: root,
      name: root,
      scripts: new Set<string>(),
    }));
    expect(
      await removedImportTargets(fixture.root, base, changed, {
        workspaces,
        include: isQualityPath,
      }),
    ).toEqual([{ directory, file }]);
  } finally {
    restore();
    await fixture.remove();
  }
});
