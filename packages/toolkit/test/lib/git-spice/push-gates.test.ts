import { describe, expect, test } from "vitest";
import { createBaseIo } from "#lib/git-spice/merge.ts";
import { runPushGates } from "#lib/git-spice/push-gates.ts";
import { runGitSpiceSubmit } from "#lib/git-spice/submit.ts";
import {
  initPackageRepo,
  registerTempDirs,
  runGit as git,
  seedSpiceDataRef,
} from "./spice-test-harness.ts";

const { makeTempDir } = registerTempDirs();

/** A repository with a two-branch stack: main <- lower <- upper. */
async function stack(manifest: Record<string, unknown>): Promise<string> {
  const repo = await makeTempDir("toolkit-push-gates-");
  await initPackageRepo(repo, manifest);
  for (const branch of ["lower", "upper"]) {
    await git(repo, ["checkout", "-b", branch]);
    await git(repo, ["commit", "--allow-empty", "-m", branch]);
  }
  return repo;
}

async function gate(
  repo: string,
  targets: readonly string[],
  code: number,
): Promise<{ code: number; ran: string[]; errors: string[] }> {
  const errors: string[] = [];
  const ran: string[] = [];
  const io = createBaseIo({
    cwd: repo,
    stderr: (message) => errors.push(message),
  });
  const submit = { repoCwd: repo, updateOnly: false, fullArgs: [] };
  const result = await runPushGates(io, submit, targets, async (_, branch) => {
    ran.push(branch);
    return code;
  });
  return { code: result, ran, errors };
}

const GATED = { scripts: { gates: "bun scripts/gates.ts" } };

describe("runPushGates", () => {
  test.each([
    { optedIn: false, updateOnly: false, members: [] },
    {
      optedIn: true,
      updateOnly: false,
      members: [
        { branch: "lower", base: "main" },
        { branch: "upper", base: "lower", pr: 12 },
      ],
    },
    {
      optedIn: true,
      updateOnly: true,
      members: [{ branch: "upper", base: "lower", pr: 12 }],
    },
  ])(
    "passes submitted branches to opted-in gates ($optedIn, update-only $updateOnly)",
    async ({ optedIn, updateOnly, members }) => {
      const repo = await stack(
        optedIn
          ? {
              scripts: {
                ...GATED.scripts,
                "gates:submit": "bun scripts/gates.ts",
              },
            }
          : GATED,
      );
      await seedSpiceDataRef(
        repo,
        { trunk: "main" },
        {
          lower: { base: { name: "main" } },
          upper: {
            base: { name: "lower" },
            change: { github: { pr: { number: 12 } } },
          },
        },
        { makeTempDir },
      );
      const ran: string[] = [];
      const result = await runPushGates(
        createBaseIo({ cwd: repo }),
        { repoCwd: repo, updateOnly, fullArgs: [] },
        ["lower", "upper"],
        async (_, branch, current) => {
          ran.push(branch);
          expect(await current()).toEqual(members);
          return 0;
        },
      );
      expect(result).toBe(0);
      expect(ran).toEqual(["upper"]);
    },
  );

  test("gates only the tip of a stack", async () => {
    const repo = await stack(GATED);
    const result = await gate(repo, ["lower", "upper"], 0);
    expect(result).toMatchObject({ code: 0, ran: ["upper"], errors: [] });
  });

  test("gates one of two branches on the same commit", async () => {
    const repo = await stack(GATED);
    await git(repo, ["branch", "twin", "upper"]);
    const result = await gate(repo, ["lower", "upper", "twin"], 1);
    expect(result).toMatchObject({ code: 1, ran: ["upper"] });
  });

  test("refuses the push and names the branch when a gate fails", async () => {
    const repo = await stack(GATED);
    const result = await gate(repo, ["lower"], 1);
    expect(result.code).toBe(1);
    expect(result.errors.join("\n")).toContain(
      "gates failed on lower; nothing was pushed",
    );
  });

  test("does nothing in a repository without a gates script", async () => {
    const repo = await stack({ scripts: {} });
    const result = await gate(repo, ["upper"], 1);
    expect(result).toMatchObject({ code: 0, ran: [] });
  });
});

describe("submit", () => {
  test.each([
    [["branch", "submit", "--no-prompt"], 1, ["upper"], 0],
    [["branch", "submit", "--dry-run"], 0, [], 1],
  ])("%j", async (args, expected, gated, pushes) => {
    const repo = await stack(GATED);
    const ran: string[] = [];
    const errors: string[] = [];
    let spawned = 0;
    const code = await runGitSpiceSubmit(args, {
      cwd: repo,
      env: {},
      stderr: (message) => errors.push(message),
      agentsClient: null,
      runGates: async (_, branch) => {
        ran.push(branch);
        return 1;
      },
      spawnGitSpice: async () => {
        spawned += 1;
        return 0;
      },
    });
    expect(code).toBe(expected);
    expect(ran).toEqual(gated);
    expect(spawned).toBe(pushes);
  });
});
