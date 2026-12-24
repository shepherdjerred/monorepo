import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createBranchFixture, type BranchFixture } from "./branch-fixture.ts";
import type { GitFixture } from "./git-fixture.ts";
import {
  AUTOMATION_AUTHORS,
  selectAffectedExtendedTasks,
  skipReason,
} from "./index.ts";
import { formatReceipt } from "./receipt.ts";

describe("check-extended-verification on a real branch", () => {
  let fixture: GitFixture;
  let check: BranchFixture["check"];
  let receiptFor: BranchFixture["receiptFor"];
  let amend: BranchFixture["amend"];

  beforeEach(async () => {
    ({ fixture, check, receiptFor, amend } = await createBranchFixture());
  });

  afterEach(async () => {
    await fixture.remove();
  });

  test("passes when no extended task is affected", async () => {
    await fixture.put("pkgs/docs/guide.md", "# Guide, edited\n");
    fixture.commit("docs(guide): edit");
    const { code, output } = await check();
    expect(code).toBe(0);
    expect(output).toContain("no extended-tier tasks affected");
  });

  test("fails when an affected workspace has no receipt", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("not covered: alpha#test:extended");
    expect(output).toContain("bun run verify:extended");
  });

  test("passes with a receipt for the content at HEAD", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(await receiptFor(["alpha#test:extended"]));
    const { code, output } = await check();
    expect(code).toBe(0);
    expect(output).toContain("extended tier verified for HEAD");
    expect(output).toContain("covers alpha#test:extended");
  });

  test("fails when the receipt does not list every affected task", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    await fixture.put("pkgs/beta/index.ts", "export const beta = 2;\n");
    fixture.commit("feat(alpha): change both");
    amend(await receiptFor(["alpha#test:extended"]));
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("not covered: beta#test:extended");
  });

  test("fails when a later commit changes a covered workspace", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(await receiptFor(["alpha#test:extended"]));
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 3;\n");
    fixture.commit("fix(alpha): follow-up");
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain(
      "inputs changed since the run (workspace, dependency, lockfile or global file): alpha#test:extended",
    );
  });

  test("passes when a later commit touches none of the covered workspaces", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(await receiptFor(["alpha#test:extended"]));
    await fixture.put("pkgs/docs/guide.md", "# Guide, edited\n");
    fixture.commit("docs(guide): follow-up");
    const { code, output } = await check();
    expect(code).toBe(0);
    expect(output).toContain("covers alpha#test:extended");
  });

  test("combines receipts that each cover part of the branch", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(await receiptFor(["alpha#test:extended"]));
    await fixture.put("pkgs/beta/index.ts", "export const beta = 2;\n");
    fixture.commit("feat(beta): change");
    amend(await receiptFor(["beta#test:extended"]));
    const { code } = await check();
    expect(code).toBe(0);
  });

  test("a receipt for a task that no longer exists covers nothing", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(formatReceipt(new Map([["gone#test:extended", "a".repeat(20)]])));
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("inputs changed since the run");
  });

  test.each([
    `tree=${"a".repeat(40)} steps=alpha#test:extended result=passed`,
    `tasks=alpha#test:extended result=passed`,
    `tasks=alpha#test:extended@${"a".repeat(20)}`,
    "ran it",
  ])("reports %j as unreadable and not covering", async (value) => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(`Extended-Verified: ${value}`);
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("unreadable line");
    expect(output).toContain("not covered: alpha#test:extended");
  });

  test("a waiver passes and prints its reason", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend("Extended-Waived: PostgreSQL binaries do not start on this host");
    const { code, output } = await check();
    expect(code).toBe(0);
    expect(output).toContain("WAIVED");
    expect(output).toContain("Extended-Waived (");
    expect(output).toContain("PostgreSQL binaries do not start on this host");
  });

  test("without --enforce a missing receipt is reported, not failed", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    const reported = await check({ argv: [] });
    expect(reported.code).toBe(0);
    expect(reported.output).toContain("REPORT ONLY");
    expect(reported.output).toContain("not covered: alpha#test:extended");
    const enforced = await check({ argv: ["--enforce"] });
    expect(enforced.code).toBe(1);
  });

  test("reads the merge base from CI_CHANGED_BASE", async () => {
    const base = fixture.git("rev-parse", "main");
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    fixture.git("update-ref", "-d", "refs/remotes/origin/main");
    const fromEnv = await check({ env: { CI_CHANGED_BASE: base } });
    expect(fromEnv.code).toBe(1);
    await expect(check()).rejects.toThrow(/cannot resolve the change base/u);
  });

  test("skips main pushes and hosted automation", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    const push = await check({ env: { CI_PIPELINE_EVENT: "push" } });
    expect(push.code).toBe(0);
    expect(push.output).toContain("not a pull-request pipeline");
    const renovate = await check({
      env: {
        CI_PIPELINE_EVENT: "pull_request",
        CI_COMMIT_AUTHOR: "renovate[bot]",
      },
    });
    expect(renovate.code).toBe(0);
    expect(renovate.output).toContain("hosted automation");
    const agent = await check({
      env: { CI_PIPELINE_EVENT: "pull_request", CI_COMMIT_AUTHOR: "derrej" },
    });
    expect(agent.code).toBe(1);
  });
});

describe("pipeline gating", () => {
  test("applies to pull requests and local runs only", () => {
    expect(skipReason({})).toBeUndefined();
    expect(skipReason({ CI_PIPELINE_EVENT: "pull_request" })).toBeUndefined();
    expect(
      skipReason({ CI_PIPELINE_EVENT: "pull_request_metadata" }),
    ).toBeUndefined();
    for (const event of ["push", "manual", "cron", "tag"]) {
      expect(skipReason({ CI_PIPELINE_EVENT: event })).toContain(event);
    }
    for (const author of AUTOMATION_AUTHORS) {
      expect(skipReason({ CI_COMMIT_AUTHOR: author })).toContain(author);
    }
  });
});

describe("selectAffectedExtendedTasks", () => {
  test("selects nothing for an empty range of this repository", async () => {
    const root = new URL("../../..", import.meta.url).pathname;
    expect(await selectAffectedExtendedTasks(root, "HEAD...HEAD")).toEqual([]);
  }, 60_000);
});
