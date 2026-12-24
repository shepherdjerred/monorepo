import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  createDefaultGitRangeReader,
  extendedEnvironment,
  extendedRuntimeMiseToolsChanged,
  extendedTurboCommand,
  main,
  type ExtendedGitRangeReader,
} from "../../verify-extended.ts";
import {
  receiptFor,
  receiptInstructions,
  type ExtendedRuntime,
} from "./producer.ts";
import { createGitFixture, type GitFixture } from "./git-fixture.ts";

/** `verify:extended`'s receipt and the git reader both sides share. */

const TREE = "1".repeat(40);
const STEPS = ["@shepherdjerred/golink#test:extended"];
const FINGERPRINT = "a".repeat(20);
const TRAILER = `Extended-Verified: tasks=${STEPS.join(",")}@${FINGERPRINT} result=passed`;

const NO_RANGE_READER: ExtendedGitRangeReader = {
  readChangedFiles: () => Promise.resolve([]),
  readMiseTomlPair: () => Promise.resolve(undefined),
  readWorkspaces: () => Promise.resolve(new Map()),
};

function fakeRuntime(options: {
  exitCode?: number;
  steps?: string[];
  trees?: string[];
}): ExtendedRuntime & { commands: string[][] } {
  const trees = [...(options.trees ?? [TREE, TREE])];
  const commands: string[][] = [];
  return {
    commands,
    treeHash: () => Promise.resolve(trees.shift() ?? TREE),
    selectTasks: () => Promise.resolve(options.steps ?? STEPS),
    fingerprints: () =>
      Promise.resolve(new Map(STEPS.map((step) => [step, FINGERPRINT]))),
    runTurbo: (command) => {
      commands.push(command);
      return Promise.resolve(options.exitCode ?? 0);
    },
  };
}

async function runMain(
  runtime: ExtendedRuntime,
): Promise<{ code: number; printed: string }> {
  const log = vi.spyOn(console, "log").mockImplementation(() => null);
  const error = vi.spyOn(console, "error").mockImplementation(() => null);
  try {
    const code = await main(
      ["--", "--filter=@shepherdjerred/golink"],
      {},
      NO_RANGE_READER,
      runtime,
    );
    const printed = [...log.mock.calls, ...error.mock.calls]
      .map((call) => call.join(" "))
      .join("\n");
    return { code, printed };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

describe("verify:extended receipt", () => {
  test("prints the Extended-Verified trailer after a passing run", async () => {
    const runtime = fakeRuntime({});
    const { code, printed } = await runMain(runtime);
    expect(code).toBe(0);
    expect(runtime.commands[0]).toContain("--filter=@shepherdjerred/golink");
    expect(printed).toContain(TRAILER);
    expect(
      receiptInstructions(new Map([[STEPS[0] ?? "", FINGERPRINT]])),
    ).toContain(TRAILER);
  });

  test("refuses a receipt for a task without a fingerprint", () => {
    expect(() => receiptFor(["@x/a#test:extended"], new Map())).toThrow(
      "no fingerprint for @x/a#test:extended",
    );
  });

  test("prints no trailer when the run fails", async () => {
    const { code, printed } = await runMain(fakeRuntime({ exitCode: 1 }));
    expect(code).toBe(1);
    expect(printed).not.toContain("Extended-Verified");
  });

  test("prints no trailer when nothing extended was selected", async () => {
    const { code, printed } = await runMain(fakeRuntime({ steps: [] }));
    expect(code).toBe(0);
    expect(printed).not.toContain("Extended-Verified");
  });

  test("prints no trailer when the tree changed during the run", async () => {
    const { code, printed } = await runMain(
      fakeRuntime({ trees: [TREE, "2".repeat(40)] }),
    );
    expect(code).toBe(0);
    expect(printed).not.toContain("Extended-Verified:");
    expect(printed).toContain("working tree changed during the run");
  });
});

describe("the git range reader", () => {
  let fixture: GitFixture;
  let reader: ExtendedGitRangeReader;
  let base = "";

  beforeAll(async () => {
    fixture = await createGitFixture({
      "package.json": JSON.stringify({ workspaces: ["packages/a"] }),
      "scripts/package.json": JSON.stringify({ name: "@x/scripts" }),
      "packages/a/package.json": JSON.stringify({ name: "@x/a" }),
      ".mise.toml": '[tools]\nbun = "1.0.0"\n',
    });
    base = fixture.git("rev-parse", "HEAD");
    await fixture.put(".mise.toml", '[tools]\nbun = "1.1.0"\n');
    await fixture.put("packages/a/index.ts", "export {};\n");
    fixture.commit("change");
    await fixture.put("untracked.txt", "x\n");
    reader = createDefaultGitRangeReader(fixture.root);
  });

  afterAll(async () => {
    await fixture.remove();
  });

  test("lists committed changes for a range, untracked files for a ref", async () => {
    expect(
      [...((await reader.readChangedFiles(`${base}...HEAD`)) ?? [])].toSorted(),
    ).toEqual([".mise.toml", "packages/a/index.ts"]);
    expect(await reader.readChangedFiles(base)).toContain("untracked.txt");
    expect(await reader.readChangedFiles("no-such-ref...HEAD")).toBeUndefined();
  });

  test("reads .mise.toml at both ends of each range form", async () => {
    const changed = {
      base: '[tools]\nbun = "1.0.0"\n',
      target: '[tools]\nbun = "1.1.0"\n',
    };
    expect(await reader.readMiseTomlPair(`${base}...HEAD`)).toEqual(changed);
    expect(await reader.readMiseTomlPair(`${base}..HEAD`)).toEqual(changed);
    expect(await reader.readMiseTomlPair(base)).toEqual(changed);
    expect(await reader.readMiseTomlPair("no-such-ref...HEAD")).toBeUndefined();
    expect(await reader.readMiseTomlPair("no-such-ref..HEAD")).toBeUndefined();
  });

  test("maps workspace directories to package names", async () => {
    expect(await reader.readWorkspaces()).toEqual(
      new Map([
        ["scripts", "@x/scripts"],
        ["packages/a", "@x/a"],
      ]),
    );
  });
});

describe("the run's selection, as the receipt records it", () => {
  const MISE = '[tools]\nbun = "1.0.0"\nlychee = "1.0.0"\n';

  function miseReader(
    changedFiles: string[],
    target: string,
  ): ExtendedGitRangeReader {
    return {
      readChangedFiles: () => Promise.resolve(changedFiles),
      readMiseTomlPair: () => Promise.resolve({ base: MISE, target }),
      readWorkspaces: () => Promise.resolve(new Map([["packages/a", "@x/a"]])),
    };
  }

  test("runs the narrowed filter and records the tasks it selects", async () => {
    const runtime = fakeRuntime({});
    const log = vi.spyOn(console, "log").mockImplementation(() => null);
    try {
      const code = await main(
        ["--filter=...[origin/main...HEAD]", "--concurrency=2"],
        {},
        miseReader(
          [".mise.toml", "packages/a/x.ts"],
          MISE.replace('lychee = "1.0.0"', 'lychee = "2.0.0"'),
        ),
        runtime,
      );
      expect(code).toBe(0);
      expect(runtime.commands[0]).toEqual([
        ...extendedTurboCommand(["--filter=...@x/a", "--concurrency=2"]),
      ]);
      expect(runtime.commands[0]).not.toContain("--concurrency=1");
    } finally {
      log.mockRestore();
    }
  });

  test("skips the run, and prints no receipt, when only non-runtime tools changed", async () => {
    const runtime = fakeRuntime({});
    const log = vi.spyOn(console, "log").mockImplementation(() => null);
    try {
      expect(
        await main(
          ["--filter", "...[origin/main...HEAD]"],
          {},
          miseReader([".mise.toml"], `${MISE}# comment\n`),
          runtime,
        ),
      ).toBe(0);
      expect(runtime.commands).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  test("treats unreadable .mise.toml as a runtime change and keeps the Vitest cap", () => {
    expect(extendedRuntimeMiseToolsChanged("[tools", MISE)).toBe(true);
    expect(extendedEnvironment({})["CI_VITEST_MAX_WORKERS"]).toBe("2");
  });
});
