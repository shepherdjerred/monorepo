import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createGitFixture, type GitFixture } from "./git-fixture.ts";
import {
  AUTOMATION_AUTHORS,
  ENFORCEMENT_DATE,
  isEnforced,
  main,
  selectAffectedExtendedTasks,
  skipReason,
} from "./index.ts";
import { formatReceipt } from "./receipt.ts";

/** Workspaces under `pkgs/` with an extended task; `docs/` has none. */
const EXTENDED_WORKSPACES = new Set(["alpha", "beta"]);

const AFTER_ENFORCEMENT = new Date(`${ENFORCEMENT_DATE}T00:00:00Z`);
const BEFORE_ENFORCEMENT = new Date(AFTER_ENFORCEMENT.getTime() - 1);

describe("check-extended-verification on a real branch", () => {
  let fixture: GitFixture;

  beforeEach(async () => {
    fixture = await createGitFixture({
      "pkgs/alpha/index.ts": "export const alpha = 1;\n",
      "pkgs/beta/index.ts": "export const beta = 1;\n",
      "docs/guide.md": "# Guide\n",
    });
    fixture.git("switch", "--quiet", "-c", "feature");
  });

  afterEach(async () => {
    await fixture.remove();
  });

  /** Stand-in for Turbo: a changed `pkgs/<name>/` file selects its task. */
  function selectAffected(range: string): Promise<string[]> {
    const tasks = new Set<string>();
    for (const file of fixture.git("diff", "--name-only", range).split("\n")) {
      const workspace = /^pkgs\/([^/]+)\//u.exec(file)?.[1];
      if (workspace !== undefined && EXTENDED_WORKSPACES.has(workspace)) {
        tasks.add(`${workspace}#test:extended`);
      }
    }
    return Promise.resolve([...tasks].toSorted());
  }

  async function check(
    options: {
      argv?: string[];
      env?: Record<string, string>;
      now?: Date;
    } = {},
  ): Promise<{ code: number; output: string }> {
    const lines: string[] = [];
    const code = await main(options.argv ?? [], {
      repoRoot: fixture.root,
      env: options.env ?? {},
      now: () => options.now ?? AFTER_ENFORCEMENT,
      selectAffected,
      log: (line) => lines.push(line),
    });
    return { code, output: lines.join("\n") };
  }

  function receiptFor(steps: string[]): string {
    return formatReceipt({
      tree: fixture.git("rev-parse", "HEAD^{tree}"),
      steps,
    });
  }

  function amend(trailer: string): void {
    fixture.git(
      "commit",
      "--quiet",
      "--amend",
      "--no-edit",
      "--trailer",
      trailer,
    );
  }

  test("passes when no extended task is affected", async () => {
    await fixture.put("docs/guide.md", "# Guide, edited\n");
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

  test("passes with a receipt for the tree at HEAD", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(receiptFor(["alpha#test:extended"]));
    const { code, output } = await check();
    expect(code).toBe(0);
    expect(output).toContain("extended tier verified for HEAD");
    expect(output).toContain("covers alpha#test:extended");
  });

  test("fails when the receipt does not list every affected task", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    await fixture.put("pkgs/beta/index.ts", "export const beta = 2;\n");
    fixture.commit("feat(alpha): change both");
    amend(receiptFor(["alpha#test:extended"]));
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("not covered: beta#test:extended");
  });

  test("fails when a later commit changes a covered workspace (stale tree)", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(receiptFor(["alpha#test:extended"]));
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 3;\n");
    fixture.commit("fix(alpha): follow-up");
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("later commits changed alpha#test:extended");
  });

  test("passes when a later commit touches none of the covered workspaces", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(receiptFor(["alpha#test:extended"]));
    await fixture.put("docs/guide.md", "# Guide, edited\n");
    fixture.commit("docs(guide): follow-up");
    const { code, output } = await check();
    expect(code).toBe(0);
    expect(output).toContain("covers alpha#test:extended");
  });

  test("combines receipts that each cover part of the branch", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(receiptFor(["alpha#test:extended"]));
    await fixture.put("pkgs/beta/index.ts", "export const beta = 2;\n");
    fixture.commit("feat(beta): change");
    amend(receiptFor(["beta#test:extended"]));
    const { code } = await check();
    expect(code).toBe(0);
  });

  test("a receipt whose tree is not in the branch covers nothing", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(
      formatReceipt({ tree: "a".repeat(40), steps: ["alpha#test:extended"] }),
    );
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("no commit in this branch has that tree");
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

  test("reports a malformed receipt line", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend("Extended-Verified: ran it");
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("unreadable line");
  });

  test("before the enforcement date a missing receipt is reported, not failed", async () => {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    const reported = await check({ now: BEFORE_ENFORCEMENT });
    expect(reported.code).toBe(0);
    expect(reported.output).toContain(`REPORT ONLY until ${ENFORCEMENT_DATE}`);
    expect(reported.output).toContain("not covered: alpha#test:extended");
    const forced = await check({
      now: BEFORE_ENFORCEMENT,
      argv: ["--enforce"],
    });
    expect(forced.code).toBe(1);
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

  test("enforces from the enforcement date, or when forced", () => {
    expect(isEnforced(BEFORE_ENFORCEMENT, false)).toBe(false);
    expect(isEnforced(BEFORE_ENFORCEMENT, true)).toBe(true);
    expect(isEnforced(AFTER_ENFORCEMENT, false)).toBe(true);
  });
});

describe("selectAffectedExtendedTasks", () => {
  test("selects nothing for an empty range of this repository", async () => {
    const root = new URL("../../..", import.meta.url).pathname;
    expect(await selectAffectedExtendedTasks(root, "HEAD...HEAD")).toEqual([]);
  }, 60_000);
});
