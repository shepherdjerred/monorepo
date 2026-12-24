import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { IncidentDetail } from "@shepherdjerred/incidents/contract";
import {
  chooseIncidentBranch,
  commanderMessage,
  processSpawner,
  repoLocation,
  spawnerCommand,
  spawnRequest,
  worktreeSlug,
  type SpawnRequest,
} from "#lib/incidents/spawn.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const directory = await realpath(
    await mkdtemp(path.join(tmpdir(), "incident-spawn-")),
  );
  directories.push(directory);
  return directory;
}

const REQUEST: SpawnRequest = {
  message: "toolkit incident claim INC-7 --dispatch-handle handle-000000000001",
  branch: "incident/inc-7",
  title: "INC-7: Storage is read-only",
  provider: "claude-code",
  machine: null,
  repoMain: "/repo",
  repoTop: "/repo",
  root: "/home/a/.herdr/worktrees/repo",
  agentArgs: [],
  safe: false,
  launcher: "wrapper",
  argv: null,
  tab: "INC-7 commander",
  sendMessage: true,
};

async function script(body: string): Promise<{ file: string; dir: string }> {
  const dir = await tempDir();
  const file = path.join(dir, "spawner.sh");
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return { file, dir };
}

describe.skipIf(process.platform === "win32")(
  "processSpawner POSIX scripts",
  () => {
    test("the spawner gets --request-env and the request in HERDR_WORKTREE_REQUEST, not argv", async () => {
      const { file, dir } = await script(
        `printf '%s' "$*" > "$(dirname "$0")/argv"\nprintf '%s' "$HERDR_WORKTREE_REQUEST" > "$(dirname "$0")/request"`,
      );

      await expect(processSpawner(file)(REQUEST)).resolves.toEqual({
        ok: true,
      });

      await expect(readFile(path.join(dir, "argv"), "utf8")).resolves.toBe(
        "--request-env",
      );
      const sent: unknown = JSON.parse(
        await readFile(path.join(dir, "request"), "utf8"),
      );
      expect(sent).toEqual(REQUEST);
    });

    test("a failing spawner reports its last line", async () => {
      const { file } = await script(
        `echo "starting" >&2\necho "could not open space" >&2\nexit 3`,
      );

      const outcome = await processSpawner(file)(REQUEST);

      expect(outcome).toEqual({
        ok: false,
        error: "spawner.sh exited 3: could not open space",
      });
    });

    test("a missing or hung spawner is a failed spawn, not a crash", async () => {
      const missing = await processSpawner("/nonexistent/herdr-new-worktree")(
        REQUEST,
      );
      expect(missing.ok).toBe(false);

      const { file } = await script("sleep 30");
      const hung = await processSpawner(file, { timeoutMs: 200 })(REQUEST);
      expect(hung.ok).toBe(false);
    });
  },
);

test("repo location follows the Herdr dialog: main checkout and ~/.herdr/worktrees/<repo>", async () => {
  const repo = await tempDir();
  Bun.spawnSync(["git", "init", "-q", repo], { windowsHide: true });

  expect(repoLocation(repo, "/home/agent")).toEqual({
    repoMain: repo,
    repoTop: repo,
    root: path.join("/home/agent/.herdr/worktrees", path.basename(repo)),
  });
});

const INCIDENT = {
  id: "00000000-0000-4000-8000-000000000007",
  number: 7,
  identifier: "INC-7",
  kind: "incident",
  title: "Storage is read-only",
  severity: "sev2",
  status: "investigating",
  systems: ["storage"],
  components: [],
  source: "manual",
  command: {
    state: "dispatching",
    commander: null,
    dispatcher: null,
    leaseExpiresAt: "2026-11-26T12:10:00.000Z",
    takeoverEligibleAt: "2026-11-26T12:00:00.000Z",
  },
  affectedCount: 0,
  firingSignals: 0,
  declaredAt: "2026-11-26T11:50:00.000Z",
  updatedAt: "2026-11-26T12:00:00.000Z",
  resolvedAt: null,
  scheduledStart: null,
  scheduledEnd: null,
  revision: 3,
  url: "https://hub.example.ts.net/incidents/INC-7",
  summary: "",
  impact: null,
  exitCondition: "Writes succeed again.",
  suspect: null,
  creator: null,
  resolutionNote: null,
  mitigatedAt: null,
  affected: [],
  links: [],
  signals: [],
  timeline: [],
} satisfies IncidentDetail;
const LEASE = {
  handle: "handle-000000000001",
  leaseExpiresAt: "2026-11-26T12:10:00.000Z",
};

test("the first message carries the handle, and --hub-url only for a non-default Hub", () => {
  const local = commanderMessage(INCIDENT, LEASE, null);
  expect(local).toContain(
    "toolkit incident claim INC-7 --dispatch-handle handle-000000000001\n",
  );
  expect(local).not.toContain("--hub-url");

  const remote = commanderMessage(INCIDENT, LEASE, "http://127.0.0.1:7400");
  for (const command of [
    "claim INC-7 --dispatch-handle handle-000000000001",
    "update INC-7",
    "view INC-7",
    "resolve INC-7",
  ])
    expect(remote).toMatch(
      new RegExp(
        String.raw`toolkit incident ${command} --hub-url http://127\.0\.0\.1:7400`,
        "u",
      ),
    );
});

test("spawnRequest sets explicit branch, capped title, sendMessage, and optional machine", async () => {
  const repo = {
    repoMain: "/repo/monorepo",
    repoTop: "/repo/monorepo",
    root: "/home/agent/.herdr/worktrees/monorepo",
  };
  const dispatch = { ...LEASE, provider: "claude-code" };
  const longTitle = `   ${"A".repeat(75)}   `;
  const previous = Bun.env["HERDR_INCIDENT_SPAWN_MACHINE"];
  Reflect.deleteProperty(Bun.env, "HERDR_INCIDENT_SPAWN_MACHINE");
  try {
    const local = spawnRequest(
      { ...INCIDENT, title: longTitle },
      dispatch,
      repo,
      null,
    );
    expect(local).toMatchObject({
      branch: "incident/inc-7",
      title: `INC-7: ${"A".repeat(60)}`,
      provider: "claude-code",
      machine: null,
      tab: "INC-7 commander",
      sendMessage: true,
      initiator: "machine",
      labels: { "agent.source": "incident" },
    });

    expect(
      spawnRequest(
        INCIDENT,
        { ...dispatch, machine: "  macbook  " },
        repo,
        null,
      ).machine,
    ).toBe("macbook");
    expect(
      spawnRequest(INCIDENT, { ...dispatch, machine: "   " }, repo, null)
        .machine,
    ).toBeNull();

    Bun.env["HERDR_INCIDENT_SPAWN_MACHINE"] = " karpathy ";
    expect(spawnRequest(INCIDENT, dispatch, repo, null).machine).toBe(
      "karpathy",
    );
    expect(
      spawnRequest(INCIDENT, { ...dispatch, machine: null }, repo, null)
        .machine,
    ).toBeNull();
    expect(() =>
      spawnRequest(INCIDENT, { ...dispatch, provider: "auto" }, repo, null),
    ).toThrow(/resolved provider/);

    const dir = await tempDir();
    const configPath = path.join(dir, "config.toml");
    const envConfig = await loadToolkitConfig({
      environment: { HERDR_INCIDENT_SPAWN_MACHINE: "macbook" },
      configPath,
    });
    expect(await envConfig.value("incidentSpawnMachine")).toBe("macbook");

    const defaultConfig = await loadToolkitConfig({
      environment: {},
      configPath,
    });
    expect(await defaultConfig.value("incidentSpawnMachine")).toBe("");
  } finally {
    if (previous === undefined)
      Reflect.deleteProperty(Bun.env, "HERDR_INCIDENT_SPAWN_MACHINE");
    else Bun.env["HERDR_INCIDENT_SPAWN_MACHINE"] = previous;
  }
});

test("spawnerCommand falls back to bun ~/bin/herdr-new-worktree.ts on win32 when not on PATH", () => {
  expect(
    spawnerCommand("herdr-new-worktree", {
      platform: "win32",
      home: String.raw`C:\Users\Jerred`,
      which: (name) =>
        name === "bun" ? String.raw`C:\Users\Jerred\.bun\bin\bun.exe` : null,
    }),
  ).toEqual([
    String.raw`C:\Users\Jerred\.bun\bin\bun.exe`,
    String.raw`C:\Users\Jerred\bin\herdr-new-worktree.ts`,
    "--request-env",
  ]);

  expect(
    spawnerCommand("herdr-new-worktree", {
      platform: "win32",
      home: String.raw`C:\Users\Jerred`,
      which: () => null,
    }),
  ).toEqual([
    "bun",
    String.raw`C:\Users\Jerred\bin\herdr-new-worktree.ts`,
    "--request-env",
  ]);

  expect(
    spawnerCommand("herdr-new-worktree", {
      platform: "win32",
      home: String.raw`C:\Users\Jerred`,
      bunExecutable: String.raw`C:\tools\bun.exe`,
      which: () => null,
    }),
  ).toEqual([
    String.raw`C:\tools\bun.exe`,
    String.raw`C:\Users\Jerred\bin\herdr-new-worktree.ts`,
    "--request-env",
  ]);

  expect(
    spawnerCommand("herdr-new-worktree", {
      platform: "win32",
      home: String.raw`C:\Users\Jerred`,
      which: () => String.raw`C:\Users\Jerred\bin\herdr-new-worktree.exe`,
    }),
  ).toEqual(["herdr-new-worktree", "--request-env"]);

  expect(
    spawnerCommand(String.raw`C:\custom\herdr-new-worktree`, {
      platform: "win32",
      home: String.raw`C:\Users\Jerred`,
      which: () => null,
    }),
  ).toEqual([String.raw`C:\custom\herdr-new-worktree`, "--request-env"]);

  expect(
    spawnerCommand("custom-spawner", {
      platform: "win32",
      home: String.raw`C:\Users\Jerred`,
      which: () => null,
    }),
  ).toEqual(["custom-spawner", "--request-env"]);

  expect(
    spawnerCommand("herdr-new-worktree", {
      platform: "darwin",
      home: "/Users/jerred",
      which: () => null,
    }),
  ).toEqual(["herdr-new-worktree", "--request-env"]);
});

test("chooseIncidentBranch suffixes colliding worktree paths and branch refs", async () => {
  const repo = {
    repoMain: "/repo/monorepo",
    repoTop: "/repo/monorepo",
    root: "/home/agent/.herdr/worktrees/monorepo",
  };
  expect(worktreeSlug("incident/inc-50")).toBe("incident-inc-50");
  expect(worktreeSlug("incident/inc-50-2")).toBe("incident-inc-50-2");

  // Neither path nor branch exists -> base branch.
  await expect(
    chooseIncidentBranch("INC-50", repo, {
      pathExists: () => false,
      branchExists: () => false,
    }),
  ).resolves.toBe("incident/inc-50");

  // First attempt's worktree directory still exists on disk -> -2.
  const firstPath = path.join(repo.root, "incident-inc-50");
  await expect(
    chooseIncidentBranch("INC-50", repo, {
      pathExists: (candidate) => candidate === firstPath,
      branchExists: () => false,
    }),
  ).resolves.toBe("incident/inc-50-2");

  // First path exists and second branch ref exists -> -3.
  const thirdBranch = await chooseIncidentBranch("INC-50", repo, {
    pathExists: (candidate) => candidate === firstPath,
    branchExists: (branch) => branch === "incident/inc-50-2",
  });
  expect(thirdBranch).toBe("incident/inc-50-3");

  // spawnRequest uses the resolved branch override.
  expect(
    spawnRequest(
      { ...INCIDENT, identifier: "INC-50" },
      { ...LEASE, provider: "codex", branch: thirdBranch },
      repo,
      null,
    ).branch,
  ).toBe("incident/inc-50-3");
});

test("defaultWorktreeCollisionCheck detects real worktree directories and git branch refs", async () => {
  const repoMain = await tempDir();
  const root = await tempDir();
  Bun.spawnSync(["git", "init", "-q", repoMain], { windowsHide: true });
  Bun.spawnSync(
    ["git", "-C", repoMain, "config", "user.email", "t@example.com"],
    { windowsHide: true },
  );
  Bun.spawnSync(["git", "-C", repoMain, "config", "user.name", "Test"], {
    windowsHide: true,
  });
  Bun.spawnSync(
    ["git", "-C", repoMain, "commit", "--allow-empty", "-q", "-m", "init"],
    { windowsHide: true },
  );
  Bun.spawnSync(["git", "-C", repoMain, "branch", "incident/inc-50-2"], {
    windowsHide: true,
  });
  await mkdir(path.join(root, "incident-inc-50"), { recursive: true });

  const repo = { repoMain, repoTop: repoMain, root };
  await expect(chooseIncidentBranch("INC-50", repo)).resolves.toBe(
    "incident/inc-50-3",
  );
});
