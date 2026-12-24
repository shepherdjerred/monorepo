import { afterEach, describe, expect, test } from "vitest";
import {
  createGitFixture,
  type GitFixture,
} from "../extended-verification/git-fixture.ts";
import {
  BASELINE_FILE,
  LEGACY_REASON,
  SNAPSHOT_KEY,
  parseSection,
  unreviewedCount,
  type Recorded,
} from "./judge.ts";
import { legacyFailuresSinceBase } from "./merge-base.ts";

const RC = ".shellcheckrc";
const OXLINT = "packages/a/oxlint.config.ts";
const COLLECTORS = "scripts/checks/config-suppressions/repo-tools.ts";
const RECORDED: Recorded = {
  [RC]: {
    "disable SC1000": LEGACY_REASON,
    "disable SC2000": "reviewed: noisy",
    "disable SC3000": LEGACY_REASON,
    "disable SC4000": "reviewed: style",
    "disable SC5000": LEGACY_REASON,
  },
};
const RC_TEXT = "disable=SC1000,SC2000,SC3000,SC4000,SC5000\n";

const baseline = (recorded: Recorded): string =>
  `${JSON.stringify({ [SNAPSHOT_KEY]: recorded }, null, 2)}\n`;

function without(...codes: string[]): Recorded {
  return {
    [RC]: Object.fromEntries(
      Object.entries(RECORDED[RC] ?? {}).filter(
        ([entry]) => !codes.includes(entry),
      ),
    ),
  };
}

const isNew = (config: string, entry: string): string =>
  `${config}: "${entry}" is new since the merge base; it needs a real reason, not "${LEGACY_REASON}".`;

let repo: GitFixture;

afterEach(async () => {
  await repo.remove();
});

/** A `main` with the recorded section, and a branch on it. */
async function setup(
  recorded: Recorded = RECORDED,
  files: Readonly<Record<string, string>> = {},
): Promise<void> {
  repo = await createGitFixture({
    [RC]: RC_TEXT,
    [COLLECTORS]: "// v1\n",
    [BASELINE_FILE]: baseline(recorded),
    ...files,
  });
  repo.git("switch", "--quiet", "-c", "feature");
}

/** Commit the section (and files) on the branch and judge it. */
async function judge(
  recorded: Recorded,
  files: Readonly<Record<string, string>> = {},
  env: Readonly<Record<string, string>> = {},
): Promise<string[]> {
  await repo.put(BASELINE_FILE, baseline(recorded));
  for (const [file, text] of Object.entries(files)) await repo.put(file, text);
  repo.commit("change");
  return legacyFailuresSinceBase(repo.root, recorded, env);
}

// Real git repositories: slow on a loaded host, so the suite allows 60 s.
describe("legacyFailuresSinceBase", { timeout: 60_000 }, () => {
  test("a new legacy entry fails, alone or swapped for a removed one", async () => {
    await setup();
    const added = { [RC]: { ...RECORDED[RC], "disable SC9": LEGACY_REASON } };
    expect(await judge(added)).toStrictEqual([isNew(RC, "disable SC9")]);
    const swapped = {
      [RC]: { ...without("disable SC1000")[RC], "disable SC9": LEGACY_REASON },
    };
    expect(await judge(swapped)).toStrictEqual([isNew(RC, "disable SC9")]);
  });

  test("a reviewed entry turned back into legacy fails", async () => {
    await setup();
    const demoted = {
      [RC]: { ...RECORDED[RC], "disable SC2000": LEGACY_REASON },
    };
    expect(await judge(demoted)).toStrictEqual([
      `${RC}: "disable SC2000" had the reason "reviewed: noisy" at the merge base; restore it instead of "${LEGACY_REASON}".`,
    ]);
  });

  test("a moved config cannot carry legacy entries, even with a collector change", async () => {
    await setup();
    repo.git("rm", "--quiet", RC);
    const moved = `packages/a/${RC}`;
    expect(
      await judge(
        { [moved]: { "disable SC1000": LEGACY_REASON } },
        { [moved]: RC_TEXT, [COLLECTORS]: "// v2\n" },
      ),
    ).toStrictEqual([isNew(moved, "disable SC1000")]);
  });

  test("a new collector may file what its config already had, nothing more", async () => {
    await setup({});
    const recorded = {
      [RC]: { "disable SC1000": LEGACY_REASON, "disable SC9": LEGACY_REASON },
    };
    expect(
      await judge(recorded, {
        [RC]: "disable=SC1000,SC9\n",
        [COLLECTORS]: "// v2\n",
      }),
    ).toStrictEqual([isNew(RC, "disable SC9")]);
  });

  test("a collector that renames a reviewed entry cannot make it legacy", async () => {
    await setup({ [RC]: { "off SC2000": "reviewed: noisy" } });
    expect(
      await judge(
        { [RC]: { "disable SC2000": LEGACY_REASON } },
        { [COLLECTORS]: "// v2\n" },
      ),
    ).toStrictEqual([isNew(RC, "disable SC2000")]);
  });

  test("a relaxation merged unrecorded is not legacy while the collectors are unchanged", async () => {
    await setup({});
    const recorded = { [RC]: { "disable SC1000": LEGACY_REASON } };
    expect(
      await judge(recorded, {
        "scripts/checks/config-suppressions/tools.test.ts": "// test\n",
      }),
    ).toStrictEqual([isNew(RC, "disable SC1000")]);
  });

  test("an oxlint config, which cannot be read at the base, must be recorded there", async () => {
    const entry = { [OXLINT]: { "off no-console @ *": LEGACY_REASON } };
    const files = { [OXLINT]: "export default {};\n" };
    await setup(RECORDED, files);
    expect(
      await judge({ ...RECORDED, ...entry }, { [COLLECTORS]: "// v2\n" }),
    ).toStrictEqual([isNew(OXLINT, "off no-console @ *")]);
    await repo.remove();
    await setup({ ...RECORDED, ...entry }, files);
    expect(await judge({ ...RECORDED, ...entry })).toStrictEqual([]);
  });

  test("an unresolvable merge base throws", async () => {
    await setup();
    await expect(
      judge(RECORDED, {}, { CI_CHANGED_BASE: "no-such-ref" }),
    ).rejects.toThrow(/cannot resolve the change base/u);
    repo.git("update-ref", "-d", "refs/remotes/origin/main");
    await expect(judge(RECORDED)).rejects.toThrow(
      /cannot resolve the change base/u,
    );
  });

  test("when HEAD is the base, what it committed is compared with its parent", async () => {
    await setup();
    const added = { [RC]: { ...RECORDED[RC], "disable SC9": LEGACY_REASON } };
    expect(await judge(added, {}, { CI_CHANGED_BASE: "HEAD" })).toStrictEqual([
      isNew(RC, "disable SC9"),
    ]);
    expect(
      await judge(RECORDED, {}, { CI_CHANGED_BASE: "HEAD" }),
    ).toStrictEqual([]);
  });

  test("two changes that each remove an entry combine; a third that adds one fails", async () => {
    await setup();
    const base = repo.git("rev-parse", "main");
    const branch = async (name: string, recorded: Recorded): Promise<void> => {
      repo.git("switch", "--quiet", "-c", name, "main");
      await repo.put(BASELINE_FILE, baseline(recorded));
      repo.commit(name);
    };
    await branch("one", without("disable SC1000"));
    await branch("two", without("disable SC5000"));
    await branch("three", {
      ".a/.shellcheckrc": { "disable SC9": LEGACY_REASON },
      ...RECORDED,
    });
    // A Merge Train commit: the combined tree with main as its only parent.
    const combine = (a: string, b: string): string => {
      const tree = repo.git("merge-tree", "--write-tree", a, b);
      const commit = repo.git("commit-tree", tree, "-p", base, "-m", "train");
      repo.git("switch", "--quiet", "--detach", commit);
      return commit;
    };
    const judgeTrain = async (): Promise<[number, string[]]> => {
      const recorded = parseSection(
        await Bun.file(`${repo.root}/${BASELINE_FILE}`).text(),
      );
      return [
        unreviewedCount(recorded),
        await legacyFailuresSinceBase(repo.root, recorded, {
          CI_CHANGED_BASE: base,
        }),
      ];
    };
    const train = combine("one", "two");
    expect(await judgeTrain()).toStrictEqual([1, []]);
    combine(train, "three");
    expect(await judgeTrain()).toStrictEqual([
      2,
      [isNew(".a/.shellcheckrc", "disable SC9")],
    ]);
  });
});
