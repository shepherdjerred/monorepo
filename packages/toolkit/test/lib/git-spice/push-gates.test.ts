import { describe, expect, test } from "vitest";
import path from "node:path";
import { createBaseIo } from "#lib/git-spice/merge.ts";
import { runPushGates } from "#lib/git-spice/push-gates.ts";
import { runGitSpiceSubmit } from "#lib/git-spice/submit.ts";
import { registerTempDirs, runGit as git } from "./spice-test-harness.ts";

const { makeTempDir } = registerTempDirs();

/** A repository with a two-branch stack: main <- lower <- upper. */
async function stack(manifest: Record<string, unknown>): Promise<string> {
  const repo = await makeTempDir("toolkit-push-gates-");
  await git(repo, ["init", "--initial-branch", "main"]);
  await git(repo, ["config", "commit.gpgsign", "false"]);
  await git(repo, ["config", "user.email", "test@example.com"]);
  await git(repo, ["config", "user.name", "Toolkit Test"]);
  await Bun.write(path.join(repo, "package.json"), JSON.stringify(manifest));
  await git(repo, ["add", "package.json"]);
  await git(repo, ["commit", "-m", "base"]);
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
  const result = await runPushGates(io, repo, targets, async (_, branch) => {
    ran.push(branch);
    return code;
  });
  return { code: result, ran, errors };
}

const GATED = { scripts: { gates: "bun scripts/gates.ts" } };

describe("runPushGates", () => {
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
