/**
 * A feature branch in the test monorepo with the check run against it, a way to
 * record receipts and a main to rebase onto.
 */

import type { GitFixture } from "./git-fixture.ts";
import { main } from "./index.ts";
import { formatReceipt } from "./receipt.ts";
import { createMonorepoFixture, fixtureFingerprints } from "./turbo-fixture.ts";

/** The extended tasks a changed workspace selects, as in the fixture's graph. */
const SELECTED_BY: Readonly<Record<string, string>> = {
  alpha: "alpha#test:extended",
  lib: "alpha#test:extended",
  beta: "beta#test:extended",
};

export type BranchFixture = {
  readonly fixture: GitFixture;
  readonly check: (options?: {
    argv?: string[];
    env?: Record<string, string>;
  }) => Promise<{ code: number; output: string }>;
  /** The receipt a run of `steps` on HEAD would print. */
  readonly receiptFor: (steps: string[]) => Promise<string>;
  readonly amend: (trailer: string) => void;
  /** Commit an edit to `alpha` with the receipt of a run on it. */
  readonly verifiedAlphaChange: () => Promise<void>;
  /** Land an edit on main, then rebase the feature branch onto it. */
  readonly rebaseOnto: (file: string, text: string) => Promise<void>;
};

export async function createBranchFixture(): Promise<BranchFixture> {
  const fixture = await createMonorepoFixture();
  fixture.git("switch", "--quiet", "-c", "feature");

  /** Stand-in for Turbo's selection of a range. */
  function selectAffected(range: string): Promise<string[]> {
    const tasks = new Set<string>();
    for (const file of fixture.git("diff", "--name-only", range).split("\n")) {
      const workspace = /^pkgs\/([^/]+)\//u.exec(file)?.[1] ?? "";
      const task = SELECTED_BY[workspace];
      if (task !== undefined) tasks.add(task);
    }
    return Promise.resolve([...tasks].toSorted());
  }

  async function check(
    options: {
      argv?: string[];
      env?: Record<string, string>;
    } = {},
  ): Promise<{ code: number; output: string }> {
    const lines: string[] = [];
    const code = await main(options.argv ?? ["--enforce"], {
      repoRoot: fixture.root,
      env: options.env ?? {},
      selectAffected,
      fingerprintsAtHead: () => fixtureFingerprints(fixture),
      log: (line) => {
        lines.push(line);
      },
    });
    return { code, output: lines.join("\n") };
  }

  async function receiptFor(steps: string[]): Promise<string> {
    const fingerprints = await fixtureFingerprints(fixture);
    return formatReceipt(
      new Map(steps.map((step) => [step, fingerprints.get(step) ?? ""])),
    );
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

  async function verifiedAlphaChange(): Promise<void> {
    await fixture.put("pkgs/alpha/index.ts", "export const alpha = 2;\n");
    fixture.commit("feat(alpha): change");
    amend(await receiptFor(["alpha#test:extended"]));
  }

  async function rebaseOnto(file: string, text: string): Promise<void> {
    fixture.git("switch", "--quiet", "main");
    await fixture.put(file, text);
    fixture.commit(`main: edit ${file}`);
    fixture.git("update-ref", "refs/remotes/origin/main", "HEAD");
    fixture.git("switch", "--quiet", "feature");
    fixture.git("rebase", "--quiet", "main");
  }

  return {
    fixture,
    check,
    receiptFor,
    amend,
    verifiedAlphaChange,
    rebaseOnto,
  };
}
