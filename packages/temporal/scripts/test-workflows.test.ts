import path from "node:path";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { temporalWorkflowVitestNodeArgs } from "#scripts/test-workflows.ts";

const CiTestsManifestSchema = z.object({
  steps: z.array(
    z
      .object({
        name: z.string().optional(),
        runner: z.string(),
        args: z.array(z.string()).optional(),
      })
      .loose(),
  ),
});

describe("temporalWorkflowVitestNodeArgs", () => {
  test("runs src/workflows with bounded file parallelism and aligns target with ci-tests.json", async () => {
    const packageRoot = path.resolve(import.meta.dirname, "..");
    const repositoryRoot = path.resolve(packageRoot, "../..");
    const manifest = CiTestsManifestSchema.parse(
      await Bun.file(path.join(packageRoot, "ci-tests.json")).json(),
    );
    const workflowSteps = manifest.steps.filter(
      (step) =>
        step.name?.startsWith("workflows-") === true &&
        step.name !== "workflows-retention",
    );
    expect(
      workflowSteps.map((step) => ({ name: step.name, args: step.args })),
    ).toEqual([
      {
        name: "workflows-media",
        args: [
          "src/workflows/media/",
          "--exclude",
          "src/workflows/media/retention.test.ts",
          "--exclude",
          "src/workflows/media/movie-editions/retention.test.ts",
        ],
      },
      {
        name: "workflows-delivery-ci",
        args: ["src/workflows/delivery", "src/workflows/ci/"],
      },
      {
        name: "workflows-core",
        args: [
          "src/workflows",
          "--exclude",
          "src/workflows/media/**",
          "--exclude",
          "src/workflows/delivery/**",
          "--exclude",
          "src/workflows/delivery*.test.ts",
          "--exclude",
          "src/workflows/ci/**",
        ],
      },
    ]);
    const retentionStep = manifest.steps.find(
      (step) => step.name === "workflows-retention",
    );
    expect(retentionStep?.args).toEqual([
      "src/workflows/media/retention.test.ts",
      "src/workflows/media/movie-editions/retention.test.ts",
    ]);

    const nodeArgs = temporalWorkflowVitestNodeArgs({
      packageRoot,
      repositoryRoot,
    });
    expect(nodeArgs).toEqual([
      path.join(packageRoot, "node_modules", "vitest", "vitest.mjs"),
      "--config",
      path.join(repositoryRoot, "vitest.config.ts"),
      "run",
      "src/workflows",
    ]);
    expect(nodeArgs).not.toContain("--no-file-parallelism");
    expect(nodeArgs).not.toContain("--exclude");
    expect(nodeArgs).not.toContain("src/workflows/agent-task.test.ts");
  });

  test("replaces default src/workflows target when an explicit workflow file is passed", () => {
    const nodeArgs = temporalWorkflowVitestNodeArgs({
      packageRoot: "/repo/packages/temporal",
      repositoryRoot: "/repo",
      extraArgs: ["src/workflows/agent-task.test.ts"],
    });
    expect(nodeArgs.slice(-2)).toEqual([
      "run",
      "src/workflows/agent-task.test.ts",
    ]);
  });

  test("keeps default src/workflows target when only CLI flags are forwarded", () => {
    const nodeArgs = temporalWorkflowVitestNodeArgs({
      packageRoot: "/repo/packages/temporal",
      repositoryRoot: "/repo",
      extraArgs: ["--reporter=verbose"],
    });
    expect(nodeArgs.slice(-2)).toEqual(["src/workflows", "--reporter=verbose"]);
  });
});
