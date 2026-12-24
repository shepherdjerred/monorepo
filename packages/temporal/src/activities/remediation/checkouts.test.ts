import {
  chmod,
  link,
  mkdir,
  readdir,
  rename,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { mergeCommandEnvironment } from "#activities/command-runner.ts";
import {
  runCommand,
  type GitCommandRunner,
} from "#activities/scout/scout-season-refresh-git.ts";
import {
  runCodexPrRemediation,
  type CodexPrRemediationDependencies,
  type RunCodexPrRemediationInput,
} from "./codex-pr-remediation.ts";
import {
  createRemediationTestGitRepo,
  fakeAgentOutcome,
} from "./remediation-test-git.ts";

const ORIGINAL = "# Guide\n\nOld link\n";
const REPAIRED = "# Guide\n\nNew link\n";
const PR_URL = "https://github.com/shepherdjerred/monorepo/pull/42";

type Fixture = Awaited<ReturnType<typeof createRemediationTestGitRepo>>;
type Call = { command: string[]; names: string[] };

let origin: Fixture;
let calls: Call[];
let bodies: string[];
let markers: string;

beforeEach(async () => {
  origin = await createRemediationTestGitRepo({
    prefix: "remediation-checkouts-",
    files: {
      ".gitignore": "node_modules\n",
      "docs/guide.md": ORIGINAL,
      "docs/nested/old.md": "# Old\n",
      "docs/run.sh": "#!/bin/sh\n",
      "AGENTS.md": "# Agents\n",
    },
  });
  await symlink("guide.md", `${origin.repoDir}/docs/alias.md`);
  await git(origin.repoDir, "add", "docs/alias.md");
  await git(origin.repoDir, "commit", "-qm", "alias");
  markers = nodePath.join(origin.tempDir, "markers");
  await mkdir(markers);
  calls = [];
  bodies = [];
});

afterEach(async () => {
  await origin.cleanup();
});

function git(cwd: string, ...args: string[]): Promise<string> {
  return runCommand(["git", ...args], { cwd });
}

/** Real commands, except the GitHub CLI and the package manager. */
const recordingRunner: GitCommandRunner = async (command, options) => {
  calls.push({
    command,
    names: Object.keys(
      mergeCommandEnvironment(Bun.env, options.env),
    ).toSorted(),
  });
  if (command[0] === "bun" || command[0] === "bunx") return "";
  if (command[0] === "gh") {
    if (command[2] === "create") {
      bodies.push(command.at(-1) ?? "");
      return PR_URL;
    }
    return command[2] === "view" ? "false" : "";
  }
  return runCommand(command, options);
};

function spec(
  overrides: Partial<RunCodexPrRemediationInput> = {},
): RunCodexPrRemediationInput {
  return {
    slug: "link-rot",
    callSite: "link-rot-remediation",
    failureTypePrefix: "LinkRotRemediation",
    prTitle: "fix(docs): repair broken links",
    prWhy: "Repair dead links.",
    prWhat: "Updated links.",
    prompt: "Fix links",
    autoMerge: true,
    formatFiles: false,
    isAllowedPath: (path) => path.startsWith("docs/"),
    verifyAndFilter: (_repoDir, changedFiles) =>
      Promise.resolve({
        verifiedFiles: changedFiles,
        resolvedCount: 1,
        unresolvedCount: 0,
        verificationSummary: "Verified.",
      }),
    ...overrides,
  };
}

function dependencies(
  edit: (repoDir: string) => Promise<void>,
  configureAutoMerge = vi.fn(() => Promise.resolve(true)),
): CodexPrRemediationDependencies {
  return {
    isRemediationEnabled: () => Promise.resolve(true),
    env: { OPENAI_API_KEY: "dummy-openai-value" },
    repoUrl: pathToFileURL(origin.repoDir).href,
    commandRunner: recordingRunner,
    mintGitHubToken: () => Promise.resolve("dummy-github"),
    configureAutoMerge,
    runAgentTurn: async (turn) => {
      await edit(turn.cwd);
      return fakeAgentOutcome();
    },
  };
}

async function proposalBranches(): Promise<string[]> {
  const refs = await git(
    origin.repoDir,
    "for-each-ref",
    "--format=%(refname:short)",
    "refs/heads/chore",
  );
  return refs === "" ? [] : refs.split("\n");
}

async function publishedChanges(): Promise<string> {
  const [branch] = await proposalBranches();
  return git(
    origin.repoDir,
    "diff",
    "--name-status",
    "--no-renames",
    "main",
    branch ?? "missing-branch",
  );
}

const editGuide = (repoDir: string): Promise<unknown> =>
  Bun.write(`${repoDir}/docs/guide.md`, REPAIRED);

async function expectRefused(
  edit: (repoDir: string) => Promise<void>,
  message: string | RegExp,
  overrides: Partial<RunCodexPrRemediationInput> = {},
  commandRunner: GitCommandRunner = recordingRunner,
): Promise<void> {
  const configureAutoMerge = vi.fn(() => Promise.resolve(true));
  await expect(
    runCodexPrRemediation(spec(overrides), {
      ...dependencies(edit, configureAutoMerge),
      commandRunner,
    }),
  ).rejects.toMatchObject({
    nonRetryable: true,
    type: "LinkRotRemediationRefused",
    message: expect.stringMatching(message),
  });
  expect(await proposalBranches()).toEqual([]);
  expect(
    calls.filter(
      ({ command }) =>
        (command[0] === "gh" && command[2] !== "list") ||
        command.includes("push") ||
        command.includes("commit"),
    ),
  ).toEqual([]);
  expect(bodies).toEqual([]);
  expect(configureAutoMerge).not.toHaveBeenCalled();
}

describe("remediation checkouts", () => {
  test("publishes an ordinary edit, a new file and a deletion", async () => {
    const result = await runCodexPrRemediation(
      spec({ autoMerge: false }),
      dependencies(async (repoDir) => {
        await editGuide(repoDir);
        await Bun.write(`${repoDir}/docs/new/page.md`, "# New\n");
        await rm(`${repoDir}/docs/nested`, { recursive: true });
        await Bun.write(`${repoDir}/AGENTS.md`, "# Other\n");
        // A commit in the agent's checkout does not hide or publish anything.
        await git(repoDir, "add", ".");
        await git(
          repoDir,
          "-c",
          "user.name=Agent",
          "-c",
          "user.email=agent@example.com",
          "commit",
          "-qm",
          "agent commit",
        );
      }),
    );

    expect(result).toMatchObject({
      outcome: "pr-created",
      prUrl: PR_URL,
      autoMergeEnabled: true,
      changedFiles: ["docs/guide.md", "docs/nested/old.md", "docs/new/page.md"],
    });
    expect(await publishedChanges()).toBe(
      "M\tdocs/guide.md\nD\tdocs/nested/old.md\nA\tdocs/new/page.md",
    );
    const branch = String(result.branchName);
    expect(
      await runCommand(["git", "show", `${branch}:docs/guide.md`], {
        cwd: origin.repoDir,
        trimStdout: false,
      }),
    ).toBe(REPAIRED);
    expect(
      await git(origin.repoDir, "log", "--format=%s", `main..${branch}`),
    ).toBe("fix(docs): repair broken links");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(
      "- Changed files (3): `docs/guide.md`, `docs/nested/old.md`, `docs/new/page.md`",
    );
  });

  test("uses no hook, setting or program from the agent's checkout", async () => {
    await runCodexPrRemediation(
      spec({ formatFiles: true }),
      dependencies(async (repoDir) => {
        await editGuide(repoDir);
        const script = `#!/bin/sh\ntouch ${markers}/"$(basename "$0")"\n`;
        const planted = [
          ".git/hooks/pre-commit",
          ".git/hooks/post-checkout",
          ".git/hooks/pre-push",
          "tools/fsmonitor",
          "tools/filter",
          "node_modules/.bin/oxfmt",
          "node_modules/.bin/git",
        ];
        for (const path of planted) {
          await Bun.write(`${repoDir}/${path}`, script);
          await chmod(`${repoDir}/${path}`, 0o755);
        }
        await Bun.write(`${repoDir}/.gitattributes`, "* filter=planted\n");
        await Bun.write(`${repoDir}/bunfig.toml`, 'preload = ["./plant.ts"]\n');
        const settings = {
          "core.fsmonitor": `${repoDir}/tools/fsmonitor`,
          "core.hooksPath": `${repoDir}/.git/hooks`,
          "filter.planted.clean": `${repoDir}/tools/filter`,
          "remote.origin.url": `${repoDir}/elsewhere`,
        };
        for (const [name, value] of Object.entries(settings)) {
          await git(repoDir, "config", name, value);
        }
        // Setting up the plants may run them. Only later runs count.
        for (const name of await readdir(markers)) {
          await rm(`${markers}/${name}`);
        }
      }),
    );

    expect(await readdir(markers)).toEqual([]);
    expect(await publishedChanges()).toBe("M\tdocs/guide.md");
  });

  test("installs the formatter before the changes are written", async () => {
    const seen: Record<string, string> = {};
    const deps = dependencies(async (repoDir) => {
      await editGuide(repoDir);
    });
    await runCodexPrRemediation(spec({ formatFiles: true }), {
      ...deps,
      commandRunner: async (command, options) => {
        const step = command[0] === "bun" ? "install" : command[2];
        if (step !== undefined && command[0]?.startsWith("bun") === true) {
          seen[step] ??= await Bun.file(`${options.cwd}/docs/guide.md`).text();
        }
        return recordingRunner(command, options);
      },
    });
    expect(seen).toEqual({ install: ORIGINAL, oxfmt: REPAIRED });
  });
});

const outside = (): string => `${origin.tempDir}/outside.md`;

describe("changes that stop a remediation", () => {
  test.each<{
    name: string;
    edit: (repoDir: string) => Promise<unknown>;
    message: RegExp;
  }>([
    {
      name: "a link in place of a file",
      edit: async (repoDir) => {
        await Bun.write(outside(), "outside\n");
        await rm(`${repoDir}/docs/guide.md`);
        await symlink(outside(), `${repoDir}/docs/guide.md`);
      },
      message: /"docs\/guide\.md": it is not a regular file/u,
    },
    {
      name: "a second name for a file",
      edit: async (repoDir) => {
        await Bun.write(outside(), "outside\n");
        await rm(`${repoDir}/docs/guide.md`);
        await link(outside(), `${repoDir}/docs/guide.md`);
      },
      message: /"docs\/guide\.md": it has more than one name/u,
    },
    {
      name: "a linked directory",
      edit: async (repoDir) => {
        await rename(`${repoDir}/docs/nested`, `${origin.tempDir}/moved`);
        await symlink(`${origin.tempDir}/moved`, `${repoDir}/docs/nested`);
      },
      message: /"docs\/nested(?:\/old\.md)?": /u,
    },
    {
      name: "a change to a file that was a link",
      edit: async (repoDir) => {
        await rm(`${repoDir}/docs/alias.md`);
        await Bun.write(`${repoDir}/docs/alias.md`, "text\n");
      },
      message: /"docs\/alias\.md": it is not a regular file in the original/u,
    },
    {
      name: "the deletion of a link",
      edit: (repoDir) => rm(`${repoDir}/docs/alias.md`),
      message: /"docs\/alias\.md": it is not a regular file in the original/u,
    },
    {
      name: "a directory in place of a file",
      edit: async (repoDir) => {
        await rm(`${repoDir}/docs/guide.md`);
        await Bun.write(`${repoDir}/docs/guide.md/page.md`, "text\n");
      },
      message: /"docs\/guide\.md": it is not a regular file/u,
    },
    {
      name: "a file mode change",
      edit: (repoDir) => chmod(`${repoDir}/docs/run.sh`, 0o755),
      message: /"docs\/run\.sh": its file mode is different/u,
    },
    {
      name: "a new program",
      edit: async (repoDir) => {
        await Bun.write(`${repoDir}/docs/new.sh`, "#!/bin/sh\n");
        await chmod(`${repoDir}/docs/new.sh`, 0o755);
      },
      message: /"docs\/new\.sh": its file mode is different/u,
    },
    {
      name: "an odd path",
      edit: (repoDir) => Bun.write(`${repoDir}/docs/a\nb.md`, "text\n"),
      message: /"docs\/a\\nb\.md": the path is not a plain one/u,
    },
    {
      name: "a very large file",
      edit: (repoDir) =>
        Bun.write(`${repoDir}/docs/large.md`, "x".repeat(17 * 1024 * 1024)),
      message: /"docs\/large\.md": it is too large/u,
    },
    {
      name: "a separate repository",
      edit: async (repoDir) => {
        await mkdir(`${repoDir}/docs/other`);
        await git(`${repoDir}/docs/other`, "init", "-q");
        await Bun.write(`${repoDir}/docs/other/page.md`, "text\n");
      },
      message: /"docs\/other\/": it is a separate repository/u,
    },
  ])(
    "$name opens no PR and enables no auto-merge",
    async ({ edit, message }) => {
      await expectRefused(async (repoDir) => {
        // The ordinary edit next to it is not published by itself.
        if (!message.source.includes("guide")) await editGuide(repoDir);
        await edit(repoDir);
      }, message);
    },
  );

  test("a directory replaced between the check and the read opens no PR", async () => {
    let agentRepoDir = "";
    await expectRefused(
      async (repoDir) => {
        agentRepoDir = repoDir;
        await Bun.write(`${repoDir}/docs/nested/old.md`, "# Edited\n");
        await mkdir(`${origin.tempDir}/elsewhere`);
        await Bun.write(`${origin.tempDir}/elsewhere/old.md`, "outside\n");
      },
      /"docs\/nested\/old\.md": it moved while it was read/u,
      {},
      async (command, options) => {
        const output = await recordingRunner(command, options);
        // The path was checked before this command, and is opened after it.
        if (command.includes("ls-tree")) {
          await rename(
            `${agentRepoDir}/docs/nested`,
            `${agentRepoDir}/docs/before`,
          );
          await symlink(
            `${origin.tempDir}/elsewhere`,
            `${agentRepoDir}/docs/nested`,
          );
        }
        return output;
      },
    );
  });

  test("a file changed while it was verified opens no PR", async () => {
    await expectRefused(
      async (repoDir) => {
        await editGuide(repoDir);
      },
      /"docs\/guide\.md": it is different from the checked contents/u,
      {
        verifyAndFilter: async (repoDir, changedFiles) => {
          await Bun.write(`${repoDir}/docs/guide.md`, "other\n");
          return {
            verifiedFiles: changedFiles,
            resolvedCount: 1,
            unresolvedCount: 0,
            verificationSummary: "Verified.",
          };
        },
      },
    );
  });

  test.each([
    {
      name: "different contents",
      path: "docs/guide.md",
      message: /"docs\/guide\.md": it is /u,
    },
    {
      name: "one more file",
      path: "docs/extra.md",
      message: /"docs\/extra\.md": it was not checked/u,
    },
  ])("$name in the publish checkout stop the commit", async (scenario) => {
    const configureAutoMerge = vi.fn(() => Promise.resolve(true));
    const deps = dependencies(async (repoDir) => {
      await editGuide(repoDir);
    }, configureAutoMerge);
    await expect(
      runCodexPrRemediation(spec(), {
        ...deps,
        commandRunner: async (command, options) => {
          const output = await recordingRunner(command, options);
          if (command.includes("add") && command.at(-1) === "docs/guide.md") {
            await Bun.write(`${options.cwd}/${scenario.path}`, "other\n");
          }
          return output;
        },
      }),
    ).rejects.toMatchObject({
      type: "LinkRotRemediationRefused",
      message: expect.stringMatching(scenario.message),
    });
    expect(await proposalBranches()).toEqual([]);
    expect(bodies).toEqual([]);
    expect(calls.some(({ command }) => command.includes("commit"))).toBe(false);
    expect(configureAutoMerge).not.toHaveBeenCalled();
  });
});

describe("remediation command environment", () => {
  test("gives Git and the GitHub CLI exactly the variables they need", async () => {
    const needed = {
      GIT_AUTHOR_EMAIL: "bot@example.com",
      GIT_AUTHOR_NAME: "Bot",
      GIT_COMMITTER_EMAIL: "bot@example.com",
      GIT_COMMITTER_NAME: "Bot",
      HTTPS_PROXY: "",
      HTTP_PROXY: "",
      LANG: "C",
      LC_ALL: "C",
      LC_CTYPE: "C",
      NO_PROXY: "*",
      PATH: Bun.env["PATH"],
      SSL_CERT_DIR: "",
      SSL_CERT_FILE: "",
      TMPDIR: origin.tempDir,
    };
    const deps = dependencies(async (repoDir) => {
      await editGuide(repoDir);
    });
    await runCodexPrRemediation(spec({ formatFiles: true }), {
      ...deps,
      commandRunner: async (command, options) => {
        // An earlier run left the branch of this proposal on the remote.
        if (command[1] === "ls-remote") {
          const branch = String(command.at(-1)).replace("refs/heads/", "");
          await git(origin.repoDir, "branch", branch);
        }
        return recordingRunner(command, options);
      },
      env: {
        ...needed,
        OPENAI_API_KEY: "dummy-openai-value",
        GITHUB_APP_PRIVATE_KEY: "dummy",
        S3_ENDPOINT: "https://example.com",
        BUN_INSTALL: "/dummy",
        GIT_SSH_COMMAND: "dummy",
      },
    });

    const base = [
      ...Object.keys(needed),
      "GIT_CONFIG_GLOBAL",
      "GIT_CONFIG_NOSYSTEM",
      "GIT_TERMINAL_PROMPT",
      "HOME",
    ];
    const withToken = [...base, "GH_TOKEN"].toSorted();
    const withAskpass = [...withToken, "GIT_ASKPASS"].toSorted();
    const expectedNames = (command: string[]): string[] => {
      if (command[0] === "gh") return withToken;
      const publishes =
        command[1] === "ls-remote" ||
        command[1] === "push" ||
        (command[1] === "fetch" && !command.includes("--quiet"));
      return publishes ? withAskpass : base.toSorted();
    };
    const checked = calls.filter(
      ({ command }) => !command[0]?.startsWith("bun"),
    );
    // Main's history and the branch are both fetched with the token.
    expect(
      checked.filter(({ names }) => names.includes("GIT_ASKPASS")).length,
    ).toBe(4);
    for (const { command, names } of checked) {
      expect({ command, names }).toEqual({
        command,
        names: expectedNames(command),
      });
    }
    const formatter = calls.filter(({ command }) => command[0] === "bunx");
    expect(formatter.map(({ names }) => names)).toEqual([
      base.toSorted(),
      [...base, "BUN_INSTALL_CACHE_DIR"].toSorted(),
    ]);
  });

  test("removes every checkout at the end", async () => {
    const dirs = new Set<string>();
    const deps = dependencies(async (repoDir) => {
      await editGuide(repoDir);
    });
    await runCodexPrRemediation(spec(), {
      ...deps,
      commandRunner: (command, options) => {
        dirs.add(options.cwd);
        return recordingRunner(command, options);
      },
    });
    // The agent's checkout with its parent, the check and publish checkouts.
    expect(dirs.size).toBeGreaterThanOrEqual(4);
    for (const dir of dirs) {
      await expect(stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });
});
