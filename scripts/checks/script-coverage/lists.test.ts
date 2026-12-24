import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createTempGitRepo, type TempGitRepo } from "../../lib/test-git.ts";
import {
  coveredTests,
  parseUncoveredTests,
  UNCOVERED_FILE,
  uncoveredListErrors,
} from "./lists.ts";
import {
  collectUncoveredListErrors,
  readUncoveredTests,
  selectableTests,
} from "./repository.ts";

const REASON = "loads scripts/lib/x.ts, which is 10% covered";
const tests = ["scripts/a.test.ts", "scripts/b.test.ts"];

function errors(...lines: string[]): string[] {
  return uncoveredListErrors(parseUncoveredTests(lines.join("\n")), tests);
}

describe("uncovered list", () => {
  test("accepts sorted entries with a reason and leaves only those tests out", () => {
    const lines = ["# note", "", `scripts/b.test.ts: ${REASON}`];
    expect(errors(...lines)).toEqual([]);
    expect(coveredTests(parseUncoveredTests(lines.join("\n")), tests)).toEqual([
      "scripts/a.test.ts",
    ]);
  });

  test.each(["scripts/b.test.ts", "scripts/b.test.ts: slow"])(
    "fails on an entry without a reason: %j",
    (line) => {
      expect(errors(line)).toEqual([
        `${UNCOVERED_FILE}: scripts/b.test.ts has no reason of at least 20 characters; write it as "<path>: <reason>"`,
      ]);
    },
  );

  test.each([
    ["unsorted", "scripts/b.test.ts", "scripts/a.test.ts"],
    ["repeated", "scripts/a.test.ts", "scripts/a.test.ts"],
  ])("fails on %s entries", (_case, first, second) => {
    expect(errors(`${first}: ${REASON}`, `${second}: ${REASON}`)).toEqual([
      `${UNCOVERED_FILE}: ${second} is out of order or repeated; keep one entry per line in code-unit order`,
    ]);
  });

  test("fails on an entry that names no test", () => {
    expect(errors(`scripts/gone.test.ts: ${REASON}`)).toEqual([
      `${UNCOVERED_FILE}: scripts/gone.test.ts is not a test the scripts Vitest config selects; remove or correct the line`,
    ]);
  });
});

// Real git repositories: slow on a loaded host, so the suite allows 60 s.
describe("uncovered list in a repository", { timeout: 60_000 }, () => {
  let repo: TempGitRepo;
  let base = "";

  const write = async (file: string, text: string) => {
    await Bun.write(path.join(repo.directory, file), text);
  };
  const collect = () =>
    collectUncoveredListErrors(repo.directory, { CI_CHANGED_BASE: base });
  const covered = async () =>
    coveredTests(
      await readUncoveredTests(repo.directory),
      await selectableTests(repo.directory),
    ).sort();
  const commit = async () => {
    await repo.git(["add", "."]);
    await repo.git(["commit", "--quiet", "--message", "change"]);
    const head = await repo.git(["rev-parse", "HEAD"]);
    return head.trim();
  };
  const addNewEntry = async (reason: string) => {
    await write("scripts/new.test.ts", "new\n");
    await write(
      UNCOVERED_FILE,
      `scripts/new.test.ts: ${reason}\nscripts/old.test.ts: ${REASON}\n`,
    );
    await commit();
  };

  beforeEach(async () => {
    repo = await createTempGitRepo("uncovered-tests-");
    await write("scripts/a.test.ts", "covered\n");
    await write("scripts/old.test.ts", "a test that is not covered yet\n");
    await write("ci/scripts/b.spec.ts", "covered\n");
    await write("packages/ops-model/src/catalog.test.ts", "covered\n");
    await write("scripts/a.ts", "not a test\n");
    await write("packages/app/src/c.test.ts", "another workspace\n");
    await write(UNCOVERED_FILE, `scripts/old.test.ts: ${REASON}\n`);
    base = await commit();
  });

  afterEach(async () => {
    await repo.cleanup();
  });

  test("covers a new test with no edit, before and after it is committed", async () => {
    const before = [
      "ci/scripts/b.spec.ts",
      "packages/ops-model/src/catalog.test.ts",
      "scripts/a.test.ts",
    ];
    expect(await covered()).toEqual(before);
    await write("scripts/new.test.ts", "new\n");
    expect(await covered()).toEqual([...before, "scripts/new.test.ts"]);
    await commit();
    expect(await covered()).toEqual([...before, "scripts/new.test.ts"]);
    expect(await collect()).toEqual([]);
  });

  test("refuses a new entry whose reason names no Tracker issue", async () => {
    await addNewEntry(REASON);
    expect(await collect()).toEqual([
      `${UNCOVERED_FILE}: scripts/new.test.ts is new since the change base; remove the line so the test runs under the 90% gate, or name the Tracker issue (AI-<n>) that will cover it in the reason`,
    ]);
  });

  test("allows a new entry whose reason names a Tracker issue", async () => {
    await addNewEntry(`${REASON}; AI-1234 covers the rest`);
    expect(await collect()).toEqual([]);
  });

  test("lets an entry follow a moved test, or go away", async () => {
    await repo.git(["mv", "scripts/old.test.ts", "scripts/moved.test.ts"]);
    await write(UNCOVERED_FILE, `scripts/moved.test.ts: ${REASON}\n`);
    await commit();
    expect(await collect()).toEqual([]);

    await write(UNCOVERED_FILE, "");
    expect(await collect()).toEqual([]);
  });

  test("accepts the change that introduces the list", async () => {
    await repo.git(["rm", "--quiet", UNCOVERED_FILE]);
    base = await commit();
    await write(UNCOVERED_FILE, `scripts/old.test.ts: ${REASON}\n`);
    expect(await collect()).toEqual([]);
  });
});
