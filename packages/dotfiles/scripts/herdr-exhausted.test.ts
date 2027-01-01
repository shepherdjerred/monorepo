import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { z } from "zod";

const herdrDir = path.join(
  import.meta.dirname,
  "../private_dot_config/herdr-app",
);
const modsDir = path.join(herdrDir, "mods");

async function writeQuotaModule(tempDir: string): Promise<void> {
  await Bun.write(
    path.join(tempDir, "quota.js"),
    await Bun.file(path.join(modsDir, "my-agents/quota.js")).text(),
  );
}

async function writeRegistrySubagents(tempDir: string): Promise<void> {
  await Bun.write(
    path.join(tempDir, "registry-subagents.js"),
    await Bun.file(
      path.join(modsDir, "my-agents/registry-subagents.js"),
    ).text(),
  );
  await Bun.write(
    path.join(tempDir, "fleet-graph.js"),
    await Bun.file(path.join(modsDir, "my-agents/fleet-graph.js")).text(),
  );
  await Bun.write(
    path.join(tempDir, "machines.js"),
    await Bun.file(path.join(modsDir, "my-agents/machines.js")).text(),
  );
  await Bun.write(
    path.join(tempDir, "initiator.js"),
    await Bun.file(path.join(modsDir, "my-agents/initiator.js")).text(),
  );
}

const WINDOWS_KNOWN_AGENTS = [
  { key: "claude", name: "Claude Code", installed: true, run: ["claude"] },
  {
    key: "codex",
    name: "Codex",
    installed: true,
    run: ["codex", "--no-daemon"],
  },
  {
    key: "antigravity",
    name: "Antigravity",
    installed: true,
    run: ["agy"],
  },
  // Herdr knows agents these dotfiles do not support; they are never offered.
  { key: "opencode", name: "OpenCode", installed: true, run: ["opencode"] },
  { key: "grok", name: "Grok", installed: true, run: ["grok"] },
  { key: "muse", name: "Meta Muse", installed: true, run: ["muse"] },
  { key: "gemini", name: "Gemini", installed: false, run: ["gemini"] },
];

const SAMPLE_QUOTAS = [
  {
    provider: "anthropic",
    windows: [
      {
        window_id: "7d",
        window_kind: "weekly",
        used_percent: 20,
        resets_at: "2026-12-24T00:00:00Z",
      },
    ],
  },
  {
    provider: "openai",
    windows: [
      {
        window_id: "5h",
        window_kind: "5h",
        used_percent: 100,
        resets_at: "2026-12-20T03:00:00Z",
      },
    ],
  },
  {
    provider: "xai",
    windows: [{ window_id: "5h", window_kind: "5h", used_percent: 95 }],
  },
  {
    provider: "google",
    windows: [
      {
        window_id: "antigravity-gemini-5h",
        window_kind: "5h",
        used_percent: 0.013,
      },
      {
        window_id: "antigravity-gemini-weekly",
        window_kind: "weekly",
        used_percent: 99.27,
      },
      {
        window_id: "antigravity-3p-5h",
        window_kind: "5h",
        used_percent: 0.28,
      },
      {
        window_id: "antigravity-3p-weekly",
        window_kind: "weekly",
        used_percent: 99.33,
      },
    ],
  },
];

const AGY_WEEKLY_SPENT_QUOTAS = [
  {
    provider: "google",
    windows: [
      {
        window_id: "antigravity-gemini-weekly",
        window_kind: "weekly",
        used_percent: 100,
      },
      {
        window_id: "antigravity-gemini-5h",
        window_kind: "5h",
        used_percent: 0,
      },
      {
        window_id: "antigravity-3p-weekly",
        window_kind: "weekly",
        used_percent: 99,
      },
      {
        window_id: "antigravity-3p-5h",
        window_kind: "5h",
        used_percent: 0,
      },
    ],
  },
];

const CLAUDE_SPENT_QUOTAS = [
  {
    provider: "anthropic",
    plan_tier: "Max 20x",
    windows: [
      {
        window_id: "7d",
        window_kind: "weekly",
        used_percent: 100,
        resets_at: "2026-12-24T00:00:00Z",
      },
      {
        window_id: "7d_sonnet",
        window_kind: "7d_sonnet",
        used_percent: 72,
        resets_at: "2026-12-24T00:00:00Z",
      },
    ],
  },
];

test("programs.json configures Meta Muse and does not launch Cursor", async () => {
  const raw: unknown = await Bun.file(
    path.join(herdrDir, "programs.json"),
  ).json();
  const parsed = z
    .object({
      programs: z
        .object({
          muse: z.object({
            name: z.string(),
            icon: z.string(),
            agent: z.boolean(),
            run: z.array(z.string()),
          }),
        })
        .strict(),
    })
    .parse(raw);

  expect(parsed.programs.muse.run).toEqual(["muse"]);
  expect(parsed.programs.muse.agent).toBe(true);
  expect(raw).not.toHaveProperty("programs.cursor");
});

async function setupMyAgentsMod(
  tempDir: string,
  exportsList: string[],
  platform = "windows",
): Promise<void> {
  const rawMain = await Bun.file(
    path.join(modsDir, "my-agents/main.js"),
  ).text();
  const instrumented = `${rawMain
    .replace('from "gpui-kit"', 'from "./gpui-kit.js"')
    .replace('from "gpui-base"', 'from "./gpui-base.js"')
    .replace(
      'from "herdr"',
      'from "./herdr.js"',
    )}\nexport { ${exportsList.join(", ")} };\n`;

  await Bun.write(
    path.join(tempDir, "gpui-kit.js"),
    "export class View {} export const div = () => ({}); export const image = () => ({}); export const svg = () => ({});\n",
  );
  await Bun.write(
    path.join(tempDir, "gpui-base.js"),
    "export const v_flex = () => ({}); export const h_flex = () => ({});\n",
  );
  await Bun.write(
    path.join(tempDir, "herdr.js"),
    [
      "const store = new Map();",
      "export const agents = () => [];",
      "export const terminals = () => [];",
      "export const panes = () => [];",
      "export const focused = () => null;",
      "export const spaces = () => [];",
      "export const run = () => null;",
      "export const theme = () => ({});",
      "export const shared = (k) => store.get(k);",
      "export const setShared = (k, v) => store.set(k, v);",
      "export const setAgentOrder = () => null;",
      "export const openOverlay = () => null;",
      "export const closeOverlay = () => null;",
      "export const props = () => ({});",
      `export const window = () => ({ platform: '${platform}' });`,
      "export const layout = () => ({});",
      "export const nextCommand = () => new Promise(() => {});",
      "export const checking = () => true;",
      "export const exec = () => Promise.resolve({ code: 1, stdout: '', stderr: '' });",
      "export const hc = () => Promise.resolve({ code: 0, stdout: '{}', stderr: '' });",
    ].join("\n"),
  );
  await writeQuotaModule(tempDir);
  await writeRegistrySubagents(tempDir);
  await Bun.write(path.join(tempDir, "main.js"), instrumented);
}

test("my-agents hides exhausted chats across local and remote machines and matches Windows PowerShell argv", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "agents-mod-test-"));
  try {
    await setupMyAgentsMod(tempDir, [
      "exhaustedFromQuotas",
      "quotaCards",
      "parseGrokUsage",
      "providerOf",
      "atLimit",
      "limits",
      "syncExhaustedFilter",
    ]);

    const runnerPath = path.join(tempDir, "runner.js");
    await Bun.write(
      runnerPath,
      [
        "import { setShared } from './herdr.js';",
        "import { exhaustedFromQuotas, quotaCards, parseGrokUsage, providerOf, atLimit, limits, syncExhaustedFilter } from './main.js';",
        `const quotas = ${JSON.stringify(SAMPLE_QUOTAS)};`,
        "export const exhausted = exhaustedFromQuotas(quotas);",
        `export const claudeSpent = exhaustedFromQuotas(${JSON.stringify(CLAUDE_SPENT_QUOTAS)});`,
        `export const claudeWindows = quotaCards(${JSON.stringify(CLAUDE_SPENT_QUOTAS)})[0].windows.map((w) => w.id);`,
        `export const agyWeeklySpent = Object.keys(exhaustedFromQuotas(${JSON.stringify(AGY_WEEKLY_SPENT_QUOTAS)}));`,
        "export const grokUsage = parseGrokUsage(JSON.stringify({ status: 'ok', plan: 'Premium', period: 'weekly', usedPercent: 20.5, resetsAt: '2026-12-25T04:43:42Z', partialFailure: null }));",
        "setShared('gateway.exhausted', exhausted);",
        "export const syncedInitial = syncExhaustedFilter({}, exhausted, [], []);",
        "setShared('agents.providerHidden', syncedInitial.hidden);",
        "setShared('gateway.autoHidden', syncedInitial.autoHidden);",
        "const argvOf = new Map([",
        String.raw`  ['t-win-codex', ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-Command', "& 'C:\\Users\\Jerred\\AppData\\Local\\Programs\\codex-cli\\bin\\codex.exe'"]],`,
        "  ['macbook/t9c', ['codex']],",
        "]);",
        "export const winCodexProvider = providerOf({ address: 't-win-codex', app: null, program: { key: 'pwsh' } }, argvOf);",
        "export const winCodexLimited = atLimit({ address: 't-win-codex', app: null, program: { key: 'pwsh' } }, argvOf);",
        "export const remoteCodexLimited = atLimit({ address: 'macbook/t9c', app: 'codex', program: { key: 'codex' } }, argvOf);",
        "export const remoteAntigravityLimited = atLimit({ address: 'karpathy/t5d', app: 'antigravity', program: { key: 'agy' } }, argvOf);",
        "export const localClaudeLimited = atLimit({ address: 't3p', app: 'claude-code', program: { key: 'claude' } }, argvOf);",
        "// Manual hide before exhaustion survives exhaustion and subsequent quota reset.",
        "export const syncedPreHiddenExhausted = syncExhaustedFilter({}, exhausted, ['codex'], []);",
        "export const syncedPreHiddenReset = syncExhaustedFilter(exhausted, {}, syncedPreHiddenExhausted.hidden, syncedPreHiddenExhausted.autoHidden);",
        "// Manual re-enable of codex while still exhausted is preserved on next poll.",
        "export const syncedManualOverride = syncExhaustedFilter(exhausted, exhausted, ['grok'], ['grok']);",
        "// Quota reset restores auto-hidden grok while keeping manually hidden claude-code.",
        "export const syncedAfterReset = syncExhaustedFilter(exhausted, {}, ['grok', 'claude-code'], ['grok']);",
        "setShared('agents.providerHidden', ['codex', 'grok', 'claude-code', 'unknown-provider']);",
        "export const manualClaudeLimited = atLimit({ address: 't3p', app: 'claude-code', program: { key: 'claude' } }, argvOf);",
        "export const manualLimitsKeys = Object.keys(limits());",
      ].join("\n"),
    );

    const mod: unknown = await import(pathToFileURL(runnerPath).href);
    const parsed = z
      .object({
        exhausted: z.record(z.string(), z.unknown()),
        claudeSpent: z.record(z.string(), z.unknown()),
        claudeWindows: z.array(z.string()),
        agyWeeklySpent: z.array(z.string()),
        grokUsage: z.object({
          plan_tier: z.string(),
          windows: z.array(
            z.object({
              window_id: z.string(),
              used_percent: z.number(),
              resets_at: z.string(),
            }),
          ),
        }),
        syncedInitial: z.object({
          hidden: z.array(z.string()),
          autoHidden: z.array(z.string()),
        }),
        syncedPreHiddenExhausted: z.object({
          hidden: z.array(z.string()),
          autoHidden: z.array(z.string()),
        }),
        syncedPreHiddenReset: z.object({
          hidden: z.array(z.string()),
          autoHidden: z.array(z.string()),
        }),
        syncedManualOverride: z.object({
          hidden: z.array(z.string()),
          autoHidden: z.array(z.string()),
        }),
        syncedAfterReset: z.object({
          hidden: z.array(z.string()),
          autoHidden: z.array(z.string()),
        }),
        winCodexProvider: z.string(),
        winCodexLimited: z.boolean(),
        remoteCodexLimited: z.boolean(),
        remoteAntigravityLimited: z.boolean(),
        localClaudeLimited: z.boolean(),
        manualClaudeLimited: z.boolean(),
        manualLimitsKeys: z.array(z.string()),
      })
      .parse(mod);

    expect(Object.keys(parsed.exhausted)).toEqual(["codex", "grok"]);
    expect(Object.keys(parsed.claudeSpent)).toEqual(["claude-code"]);
    expect(parsed.claudeWindows).toEqual(["7d"]);
    expect(parsed.agyWeeklySpent).toEqual(["antigravity-gemini"]);
    expect(parsed.grokUsage.plan_tier).toBe("Premium");
    expect(parsed.grokUsage.windows[0]).toMatchObject({
      window_id: "weekly",
      used_percent: 20.5,
      resets_at: "2026-12-25T04:43:42Z",
    });
    expect(parsed.syncedInitial).toEqual({
      hidden: ["codex", "grok"],
      autoHidden: ["codex", "grok"],
    });
    expect(parsed.syncedPreHiddenExhausted).toEqual({
      hidden: ["codex", "grok"],
      autoHidden: ["grok"],
    });
    expect(parsed.syncedPreHiddenReset).toEqual({
      hidden: ["codex"],
      autoHidden: [],
    });
    expect(parsed.syncedManualOverride).toEqual({
      hidden: ["grok"],
      autoHidden: ["grok"],
    });
    expect(parsed.syncedAfterReset).toEqual({
      hidden: ["claude-code"],
      autoHidden: [],
    });
    expect(parsed.winCodexProvider).toBe("codex");
    expect(parsed.winCodexLimited).toBe(true);
    expect(parsed.remoteCodexLimited).toBe(true);
    expect(parsed.remoteAntigravityLimited).toBe(false);
    expect(parsed.localClaudeLimited).toBe(false);
    expect(parsed.manualClaudeLimited).toBe(true);
    expect(parsed.manualLimitsKeys).toEqual(["codex", "grok", "claude-code"]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

async function runSpaces(script: string): Promise<unknown> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "spaces-mod-test-"));
  try {
    const rawMain = await Bun.file(
      path.join(modsDir, "my-spaces/main.js"),
    ).text();
    const instrumented = `${rawMain
      .replace('from "gpui-kit"', 'from "./gpui-kit.js"')
      .replace('from "gpui-base"', 'from "./gpui-base.js"')
      .replace(
        'from "herdr"',
        'from "./herdr.js"',
      )}\nexport { allAtLimit, machineIconPath };\n`;

    await Bun.write(
      path.join(tempDir, "gpui-kit.js"),
      "export class View {} export const div = () => ({}); export const svg = () => ({});\n",
    );
    await Bun.write(
      path.join(tempDir, "gpui-base.js"),
      "export const v_flex = () => ({}); export const h_flex = () => ({});\n",
    );
    await Bun.write(
      path.join(tempDir, "herdr.js"),
      [
        "export const spaces = () => [];",
        "export const machines = () => [];",
        "export const panes = () => [];",
        "export const terminals = () => [];",
        "export const run = () => null;",
        "export const props = () => ({});",
        "export const openOverlay = () => null;",
        "export const closeOverlay = () => null;",
        "export let exec;",
        "export const setExec = (fn) => { exec = fn; };",
        "export const hc = () => Promise.resolve({ code: 0, stdout: '{}', stderr: '' });",
        "export const home = () => 'C:/Users/Jerred';",
        "export const notify = () => '';",
        "export const readTextFile = () => Promise.resolve(null);",
        "export const theme = () => ({});",
        "export const shared = () => undefined;",
        "export const setShared = () => null;",
        "export const watchFolder = () => null;",
        "export const window = () => ({ platform: 'windows' });",
        "export const layout = () => ({});",
        "export const checking = () => true;",
      ].join("\n"),
    );
    await writeQuotaModule(tempDir);
    const awake = await Bun.file(
      path.join(modsDir, "my-spaces/awake.js"),
    ).text();
    await Bun.write(
      path.join(tempDir, "awake.js"),
      awake.replace('from "herdr"', 'from "./herdr.js"'),
    );
    await Bun.write(
      path.join(tempDir, "git.js"),
      await Bun.file(path.join(modsDir, "my-spaces/git.js")).text(),
    );
    await Bun.write(
      path.join(tempDir, "initiator.js"),
      await Bun.file(path.join(modsDir, "my-spaces/initiator.js")).text(),
    );
    await Bun.write(path.join(tempDir, "main.js"), instrumented);

    const runnerPath = path.join(tempDir, "runner.js");
    await Bun.write(runnerPath, script);
    return await import(pathToFileURL(runnerPath).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

test("my-spaces reads only Git refs and shares upstream counts per checkout and refresh", async () => {
  const result = await runSpaces(`
    import Spaces from './main.js';
    import { setExec } from './herdr.js';
    import { join } from 'node:path';
    import { mkdirSync } from 'node:fs';
    const cwd = import.meta.dir;
    const view = Object.assign(new Spaces(), {git: {}, checked: {}, unsure: new Set(), at: {}});
    const call = (dir, args) => {
      const r = Bun.spawnSync(['git', ...args], { cwd: dir, windowsHide: true });
      return {code:r.exitCode, stdout:r.stdout.toString(), stderr:r.stderr.toString()};
    };
    const git = (...args) => {
      const r = call(cwd, args);
      if (r.code) throw Error(r.stderr);
    };
    export const calls = [];
    export let legacy = false;
    setExec((cmd, args, opts) => {
      if (cmd !== 'git' || opts.on !== 'remote') throw Error('Unexpected git host');
      calls.push(args[0]);
      const result = call(opts.cwd, args);
      if (args[0] === 'rev-parse' && result.code === 128) legacy = true;
      return result;
    });
    const inspect = async (dir = cwd, counts = new Map()) => {
      const key = JSON.stringify(['remote', dir]);
      await view.check(key, {}, counts);
      if (view.unsure.has(key)) throw Error('Could not read refs');
      return view.git[key];
    };
    git('init', '-b', 'main');
    git('config', 'branch.autoSetupMerge', 'false');
    git('config', 'core.hooksPath', join(cwd, 'no-hooks'));
    const commit = (title) => git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
      'commit', '--no-gpg-sign', '--allow-empty', '-m', title);
    export const unborn = await inspect();
    commit('root');
    export const untracked = await inspect();
    git('branch', 'upstream');
    git('branch', '--set-upstream-to=upstream');
    commit('local');
    const linked = join(cwd, 'linked');
    git('worktree', 'add', linked, 'upstream');
    git('-C', linked, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
      'commit', '--no-gpg-sign', '--allow-empty', '-m', 'other');
    const counts = new Map();
    export const diverged = await inspect(cwd, counts);
    const nested = join(cwd, 'sub folder');
    mkdirSync(nested);
    await inspect(nested, counts);
    export const other = await inspect(linked, counts);
    commit('another');
    export const refreshed = await inspect();
    git('worktree', 'remove', linked);
    git('branch', '-D', 'upstream');
    export const gone = await inspect();
    git('switch', '--detach');
    export const detached = await inspect();
  `);
  const { legacy } = z.object({ legacy: z.boolean() }).parse(result);
  const confirmBranch = legacy ? ["for-each-ref"] : [];
  expect(result).toMatchObject({
    unborn: { branch: "main", linked: false, ahead: 0, behind: 0 },
    untracked: { branch: "main", ahead: 0, behind: 0 },
    diverged: { branch: "main", ahead: 1, behind: 1 },
    other: { branch: "upstream", linked: true },
    refreshed: { branch: "main", ahead: 2, behind: 1 },
    gone: { branch: "main", ahead: 0, behind: 0 },
    detached: { branch: "(detached)", ahead: 0, behind: 0 },
    calls: [
      "rev-parse",
      "symbolic-ref",
      "rev-parse",
      ...confirmBranch,
      "rev-parse",
      "rev-list",
      "rev-parse",
      "rev-parse",
      ...confirmBranch,
      "rev-parse",
      "rev-list",
      "rev-parse",
      "rev-parse",
      ...(legacy ? ["symbolic-ref"] : []),
    ],
  });
}, 30_000);

test("my-spaces confirms old Git upstream errors without accepting failed lookups", async () => {
  const result = await runSpaces(String.raw`
    import { usableRefs } from './git.js';
    const check = (head, code, stdout) => usableRefs(async () => ({ code, stdout }), {
      code: 128, stdout: '/repo\n/repo/.git\n' + head + '\n'
    });
    const main = 'refs/heads/main';
    export const cases = [
      await check(main, 0, main + '\t\n'),
      await check(main, 0, main + '\trefs/remotes/origin/main\n'),
      await check(main, 0, ''),
      await check(main, 128, main + '\t\n'),
      await check('HEAD', 1, ''),
      await check('HEAD', 128, ''),
    ];
  `);
  expect(result).toMatchObject({
    cases: [true, false, false, false, true, false],
  });
});

test("my-spaces hides remote and antigravity exhausted spaces and loads Windows icons from my-agents", async () => {
  const mod = await runSpaces(
    [
      "import { allAtLimit, machineIconPath } from './main.js';",
      "const limits = { antigravity: { reason: 'weekly 100%' }, codex: { reason: '5-hour exhausted' } };",
      "const argvOf = new Map();",
      "export const remoteHidden = allAtLimit(",
      "  { id: 'macbook/sp1', machine: 'macbook', tabs: [{ id: 'tb1' }] },",
      "  [{ tab: 'tb1', terminal: 'macbook/t1', app: 'codex', program: { key: 'codex', agent: true } }],",
      "  { argvOf },",
      "  limits,",
      ");",
      "export const localAntigravityHidden = allAtLimit(",
      "  { id: 'sp2', machine: null, tabs: [{ id: 'tb2' }] },",
      "  [{ tab: 'tb2', terminal: 't2', app: 'antigravity', program: { key: 'antigravity', agent: true } }],",
      "  { argvOf },",
      "  limits,",
      ");",
      "export const mixedKept = allAtLimit(",
      "  { id: 'sp3', machine: null, tabs: [{ id: 'tb3' }] },",
      "  [",
      "    { tab: 'tb3', terminal: 't3', app: 'codex', program: { key: 'codex', agent: true } },",
      "    { tab: 'tb3', terminal: 't4', app: 'claude-code', program: { key: 'claude', agent: true } },",
      "  ],",
      "  { argvOf },",
      "  limits,",
      ");",
      "export const winIcon = machineIconPath(null, null, 'windows');",
    ].join("\n"),
  );

  const parsed = z
    .object({
      remoteHidden: z.boolean(),
      localAntigravityHidden: z.boolean(),
      mixedKept: z.boolean(),
      winIcon: z.string(),
    })
    .parse(mod);

  expect(parsed.remoteHidden).toBe(true);
  expect(parsed.localAntigravityHidden).toBe(true);
  expect(parsed.mixedKept).toBe(false);
  expect(parsed.winIcon).toBe("mods/my-agents/windows.svg");
});

async function runWindowsWorktree(script: string): Promise<unknown> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "worktree-win-test-"));
  try {
    const agentsSource = await Bun.file(
      path.join(modsDir, "my-worktree/agents.js"),
    ).text();
    const rawMain = await Bun.file(
      path.join(modsDir, "my-worktree/main.js"),
    ).text();
    await Bun.write(
      path.join(tempDir, "worker.js"),
      Bun.file(path.join(modsDir, "my-worktree/worker.js")),
    );
    await Bun.write(path.join(tempDir, "agents.js"), agentsSource);
    await Bun.write(
      path.join(tempDir, "gpui-kit.js"),
      "export class View {} export const div = () => ({}); export const svg = () => ({});\n",
    );
    await Bun.write(
      path.join(tempDir, "gpui-base.js"),
      [
        "export const v_flex = () => ({});",
        "export const h_flex = () => ({});",
        "export const Input = { new: () => ({}) };",
        "export const InputState = { new: () => ({ on() {}, focus() {}, value: () => '' }) };",
        "export const Textarea = { new: () => ({}) };",
        `export const TextareaState = { new: ({ value }) => ({
          data: { text: value, tokens: [] }, events: {},
          set_auto_grow() {}, focus() {}, on(name, fn) { this.events[name] = fn; },
          content() { return this.data; }, value() { return this.data.text; },
          tokens() { return this.data.tokens; }, set_value(data) { this.data = data; },
          selected_range() { return { start: this.value().length, end: this.value().length }; },
          set_selected_range() {},
          replace_with_token(token) {
            this.data = { text: this.value() + token.text, tokens: [...this.tokens(), { token }] };
          },
        }) };`,
        "export const Scrollbar = { vertical: () => ({}) };",
      ].join("\n"),
    );
    await Bun.write(
      path.join(tempDir, "herdr.js"),
      [
        "let brimReply = { code: 1, stdout: '', stderr: 'offline' };",
        "export const setBrimReply = (reply) => { brimReply = reply; };",
        "export const run = () => null;",
        "export const props = () => ({ action: 'new', space: 'sp1' });",
        "export let dismissed = false;",
        "export const closeOverlay = () => { dismissed = true; };",
        "export const theme = () => ({});",
        "export const spaces = () => [{ id: 'sp1', name: 'monorepo', folder: 'C:/Users/Jerred/Git/monorepo', machine: null, tabs: [] }];",
        "export const panes = () => [];",
        "export let exec = (command) => Promise.resolve(command === 'brim' ? brimReply : { code: 1, stdout: '', stderr: '' });",
        "export const setExec = (fn) => { exec = fn; };",
        "export const readTextFile = () => Promise.resolve(null);",
        "export const home = () => 'C:/Users/Jerred';",
        `export let knownAgents = () => Promise.resolve(${JSON.stringify(WINDOWS_KNOWN_AGENTS)});`,
        "export const runDiscovery = (fn) => { knownAgents = fn; checking = () => false; };",
        "export const window = () => ({ platform: 'windows' });",
        "export let checking = () => true;",
      ].join("\n"),
    );
    await Bun.write(
      path.join(tempDir, "main.js"),
      rawMain
        .replace('from "gpui-kit"', 'from "./gpui-kit.js"')
        .replace('from "gpui-base"', 'from "./gpui-base.js"')
        .replace('from "herdr"', 'from "./herdr.js"'),
    );

    const runnerPath = path.join(tempDir, "runner.js");
    await Bun.write(
      runnerPath,
      [
        "import Worktree from './main.js';",
        "import { setBrimReply, setExec } from './herdr.js';",
        "const cx = { focus_handle: () => ({ focus() {} }), timer: { after() {} }, notify() {}, spawn() {} };",
        script,
      ].join("\n"),
    );
    return await import(pathToFileURL(runnerPath).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

test("my-worktree lists installed agents including antigravity and muse", async () => {
  const mod = await runWindowsWorktree(
    [
      "const view = new Worktree();",
      "view.init({}, cx);",
      "await view.loadAgents(cx);",
      "export const loadedAgents = view.agents;",
    ].join("\n"),
  );
  const AgentResultSchema = z.object({
    choices: z.array(
      z.object({
        provider: z.string().nullable(),
        available: z.boolean().optional(),
        reason: z.string().optional(),
      }),
    ),
    ranked: z.number(),
    other: z.number(),
    unavailable: z.number(),
    unranked: z.boolean().optional(),
  });
  const parsed = z
    .object({
      loadedAgents: AgentResultSchema,
    })
    .parse(mod);

  expect(parsed.loadedAgents.unranked).toBe(true);
  expect(parsed.loadedAgents.choices.map((entry) => entry.provider)).toEqual([
    "claude-code",
    "codex",
    "antigravity",
    "grok",
    "muse",
    null,
  ]);
});

test("Windows worktree refresh keeps the highlighted provider while Git and agent discovery run", async () => {
  const result = await runWindowsWorktree(String.raw`
    import { runDiscovery, dismissed } from './herdr.js';
    const previous = new Worktree();
    previous.init({}, cx);
    await previous.loadAgents(cx);

    const pending = [];
    cx.spawn = (fn) => pending.push(fn(cx));
    let resolveAgents;
    runDiscovery(() => new Promise((resolve) => { resolveAgents = resolve; }));
    export const git = [], launches = [];
    setExec(async (command, args, options) => {
      if (command === 'git') {
        git.push(args);
        return { code: 0, stdout: 'C:/tree\r\nC:/main/.git\r\n' };
      }
      launches.push([command, args.at(-2), JSON.parse(args.at(-1)), options.cwd]);
      return launches.length === 1 ? { code: 1, stderr: 'spawn failed' } : { code: 0 };
    });
    const view = new Worktree();
    view.init({}, cx);
    view.pick = 1;
    export const cached = view.provider();
    view.text = 'First message';
    view.go(cx);
    export const blocked = launches.length === 0 && !dismissed;
    resolveAgents([{key:'codex', name:'Codex', installed:true}]);
    await Promise.all(pending);
    await view.work(cx);
    export const failed = [view.error, dismissed];
    await view.work(cx);
    export const retried = [view.error, dismissed];
  `);
  expect(result).toMatchObject({
    cached: "codex",
    blocked: true,
    git: [
      [
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--git-common-dir",
      ],
    ],
    failed: ["spawn failed", false],
    retried: ["", true],
    launches: Array.from({ length: 2 }, () => [
      "bun",
      "C:/Users/Jerred/bin/herdr-new-worktree.ts",
      {
        provider: "codex",
        launcher: "profile",
        repoMain: "C:/main",
        repoTop: "C:/tree",
      },
      "C:/Users/Jerred",
    ]),
  });
});

test("Windows worktree handoff detaches the worker and closes Herdr's pipes", async () => {
  const result = await runWindowsWorktree(`
    const view = new Worktree();
    view.init({}, cx);
    export let launch, unreferenced = false;
    const request = { message: 'Test "quoted" message', launcher: 'profile' };
    setExec(async (cmd, args) => {
      if (cmd !== 'bun' || args[0] !== '-e' || args[2] !== '--') throw Error('Unexpected launcher');
      // Exercise the inline launcher with an isolated Bun API instead of starting an agent.
      const source = 'export async function launch(Bun) {' + args[1] + '}';
      const launcher = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
      await launcher.launch({
        argv: [process.execPath, ...args.slice(3)],
        file: () => ({ exists: () => true }),
        spawn(argv, { env, ...options }) {
          launch = { argv, request: JSON.parse(env.HERDR_WORKTREE_REQUEST), options };
          return { unref() { unreferenced = true; } };
        },
      });
      return { code: 0 };
    });
    await view.startWorker(request);
  `);
  expect(result).toMatchObject({
    unreferenced: true,
    launch: {
      argv: [
        process.execPath,
        "C:/Users/Jerred/bin/herdr-new-worktree.ts",
        "--request-env",
      ],
      request: { message: 'Test "quoted" message', launcher: "profile" },
      options: {
        detached: true,
        windowsHide: true,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    },
  });
});

test("Windows first-message paste keeps live image tokens through Enter and sends only those images", async () => {
  const result = await runWindowsWorktree(String.raw`
    const view = new Worktree();
    view.init({}, cx);
    view.repo = { name: 'repo', main: 'C:/repo', top: 'C:/repo' };
    view.agents = { choices: [{ provider: 'codex' }, { provider: 'claude-code' }] };
    const input = view.input;
    import { offersPlan } from './agents.js';
    const files = ['', 'C:\\Temp Dir\\one.png', 'C:\\Temp Dir\\two.png'];
    export const requests = [], copies = [];
    setExec(async (command, args, options) => {
      if (command === 'bun' && args.length === 2)
        return { code: 0, stdout: files[0] || 'C:/Temp Dir/empty.png' };
      if (command === 'bun' && args[1].includes('HERDR_WORKTREE_REQUEST'))
        requests.push(JSON.parse(args.at(-1)));
      else if (command === 'bun') copies.push(args.slice(-3));
      else if (args.includes('-STA')) {
        if (options.on) throw Error('Clipboard read was not local');
        return { code: 0, stdout: files.shift() ? 'saved' : '' };
      } else throw Error('Unexpected launch command');
      return { code: 0, stdout: '' };
    });
    let pending;
    cx.spawn = (fn) => { pending = fn(cx); };
    const edit = (text, tokens) => {
      input.set_value({ text, tokens });
      input.events.change({}, cx);
    };
    edit("What's wrong? ", []);
    input.events.paste_other({}, cx);
    await pending;
    export const empty = [view.error, view.text, view.busy];
    input.events.paste_other({}, cx);
    await pending;
    input.events.paste_other({}, cx);
    await pending;
    edit(view.text + '\n', input.tokens());
    input.events.submit({}, cx);
    await pending;
    export const modes = { plan: offersPlan('codex', { codexPlan: true }), chip: view.offers('mode', 'codex') };
    view.choose('mode', 'plan', 'codex', cx);
    await view.startInBackground();
    view.on = 'mac';
    view.userHome = '/Users/me';
    view.pick = 1;
    edit('Look [Image 2]', input.tokens().slice(1));
    await view.startInBackground();
    view.sendMessage = false;
    await view.startInBackground();
    view.sendMessage = true;
    edit('Only text', []);
    await view.startInBackground();
  `);
  expect(result).toMatchObject({
    empty: ["No image on the clipboard.", "What's wrong? ", false],
    modes: { plan: true, chip: false },
    copies: [["C:/Temp Dir/two.png", "mac", "/Users/me/.cache/herdr/two.png"]],
    requests: [
      {
        message: "What's wrong? [Image 1][Image 2]",
        agentArgs: [
          "--image",
          "C:/Temp Dir/one.png",
          "--image",
          "C:/Temp Dir/two.png",
        ],
      },
      {
        choice: { mode: "plan" },
        safe: true,
        agentArgs: [],
        message:
          "What's wrong? [Image 1][Image 2]\n" +
          '[Image 1] Open the screenshot at "C:/Temp Dir/one.png".\n' +
          '[Image 2] Open the screenshot at "C:/Temp Dir/two.png".',
      },
      {
        message:
          'Look [Image 2]\n[Image 2] Open the screenshot at "/Users/me/.cache/herdr/two.png".',
        agentArgs: [],
      },
      { sendMessage: false, message: "Look [Image 2]", agentArgs: [] },
      { message: "Only text", agentArgs: [] },
    ],
  });
});

test("closing a Windows draft cleans abandoned snips and protects only local worker inputs", async () => {
  const result = await runWindowsWorktree(String.raw`
    export const outcomes = {};
    for (const action of ['cancel', 'local', 'remote', 'failed', 'during-capture']) {
      const view = new Worktree();
      view.init({}, cx);
      view.repo = { name: 'repo', main: 'C:/repo', top: 'C:/repo' };
      view.agents = { choices: [{ provider: 'codex' }] };
      let pending;
      cx.spawn = (fn) => { pending = fn(cx); };
      setExec(async (command, args) => {
        if (args.includes('-STA')) {
          if (!args.at(-1).includes("'Open', 'Write', 'Delete'")) throw Error('Capture could recreate a discarded file');
          if (action === 'during-capture') await view.close();
          return { code: 0, stdout: 'saved' };
        }
        if (command === 'bun' && args[1].includes('HERDR_WORKTREE_REQUEST'))
          return { code: action === 'failed' ? 1 : 0, stderr: 'failed' };
        if (args[1].includes('spawnSync')) return { code: 0, stdout: '' };
        // Exercise the real reservation and cleanup helpers inside the fixture.
        const proc = Bun.spawnSync([process.execPath, ...args], {
          env: { ...Bun.env, TMPDIR: import.meta.dir, TEMP: import.meta.dir, TMP: import.meta.dir },
        });
        return { code: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
      });
      view.input.events.paste_other({}, cx);
      await pending;
      if (view.error) throw Error(view.error);
      const paths = () => Promise.all([...view.draftPngs].map((p) => Bun.file(p).exists()));
      if (action !== 'during-capture') {
        view.input.events.paste_other({}, cx);
        await pending;
        if (view.error) throw Error(view.error);
        const tokens = view.input.tokens();
        view.input.set_value({ text: '[Image 2]', tokens: tokens.slice(1) });
        view.input.events.change({}, cx);
        outcomes.beforeClose = await paths();
        if (action === 'remote') view.on = 'mac';
        if (action !== 'cancel') await view.startInBackground();
        await view.close();
      }
      outcomes[action] = await paths();
    }
  `);
  expect(result).toMatchObject({
    outcomes: {
      beforeClose: [true, true],
      cancel: [false, false],
      local: [false, true],
      remote: [false, false],
      failed: [false, false],
      "during-capture": [false],
    },
  });
});

test("my-takeover lists all installed providers and marks the current provider", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "takeover-win-test-"));
  try {
    for (const file of [
      "agents.js",
      "bulk.js",
      "bulk-ui.js",
      "bulk-sessions.js",
    ]) {
      await Bun.write(
        path.join(tempDir, file),
        await Bun.file(path.join(modsDir, "my-takeover", file)).text(),
      );
    }
    const rawMain = await Bun.file(
      path.join(modsDir, "my-takeover/main.js"),
    ).text();
    await Bun.write(
      path.join(tempDir, "gpui-kit.js"),
      "export class View {} export const div = () => ({}); export const svg = () => ({});\n",
    );
    await Bun.write(
      path.join(tempDir, "gpui-base.js"),
      [
        "export const v_flex = () => ({});",
        "export const h_flex = () => ({});",
        "export const Scrollbar = { vertical: () => ({}) };",
        "export const Textarea = { new: () => ({}) };",
        "export const TextareaState = { new: () => ({ set_auto_grow() {}, on() {}, focus() {}, value: () => '' }) };",
      ].join("\n"),
    );
    await Bun.write(
      path.join(tempDir, "herdr.js"),
      [
        "export const checking = () => true;",
        "export const props = () => ({ terminal: 't3n', pane: 'p1', tab: 'tb1', space: 'sp1' });",
        "export const closeOverlay = () => null;",
        "export const theme = () => ({});",
        "export const spaces = () => [{ id: 'sp1', name: 'monorepo', folder: 'C:/Users/Jerred/Git/monorepo', machine: null, active: true, tabs: [{ id: 'tb1', index: 1, name: '1', named: false, active: true, panes: 1 }] }];",
        "export const machines = () => [{ name: null, layout: 'ready' }];",
        "export const panes = () => [{ pane: 'p1', terminal: 't3n', tab: 'tb1', title: 'work', cwd: 'C:/Users/Jerred/Git/monorepo', app: 'codex', status: 'idle', focused: true, program: { key: 'codex', name: 'Codex', agent: true } }];",
        "export const agents = () => [];",
        "export const terminals = () => [{ address: 't3n', state: 'live' }];",
        "export const focused = () => null;",
        "export const exec = (command) => Promise.resolve(command === 'brim' ? { code: 0, stdout: '[]', stderr: '' } : { code: 1, stdout: '', stderr: '' });",
        "export const hc = () => Promise.resolve({ code: 0, stdout: '{}', stderr: '' });",
        "export const readTextFile = () => Promise.resolve(null);",
        "export const home = () => 'C:/Users/Jerred';",
        `export const knownAgents = () => Promise.resolve(${JSON.stringify(WINDOWS_KNOWN_AGENTS)});`,
        "export const window = () => ({ platform: 'windows' });",
      ].join("\n"),
    );
    await Bun.write(
      path.join(tempDir, "main.js"),
      rawMain
        .replace('from "gpui-kit"', 'from "./gpui-kit.js"')
        .replace('from "gpui-base"', 'from "./gpui-base.js"')
        .replace('from "herdr"', 'from "./herdr.js"'),
    );

    const runnerPath = path.join(tempDir, "runner.js");
    await Bun.write(
      runnerPath,
      [
        "import Takeover from './main.js';",
        "const cx = { focus_handle: () => ({ focus() {} }), timer: { after() {} }, notify() {}, spawn() {} };",
        "const view = new Takeover();",
        "view.init({}, cx);",
        "view.windowsTarget = true;",
        "await view.loadAgents(cx, view.machineLoadSeq);",
        "export const loaded = view.agents;",
      ].join("\n"),
    );

    const mod: unknown = await import(pathToFileURL(runnerPath).href);
    const parsed = z
      .object({
        loaded: z.object({
          choices: z.array(
            z.object({
              provider: z.string(),
              current: z.boolean().optional(),
              reason: z.string().optional(),
            }),
          ),
          ranked: z.number(),
          other: z.number(),
          unavailable: z.number(),
          unranked: z.boolean().optional(),
        }),
      })
      .parse(mod);

    expect(parsed.loaded.unranked).toBe(true);
    expect(parsed.loaded.ranked).toBe(0);
    expect(parsed.loaded.other).toBe(0);
    expect(parsed.loaded.unavailable).toBe(1);
    expect(parsed.loaded.choices.map((entry) => entry.provider)).toEqual([
      "claude-code",
      "antigravity",
      "grok",
      "muse",
      "codex",
    ]);
    expect(parsed.loaded.choices.at(-1)?.current).toBe(true);
    expect(parsed.loaded.choices.at(-1)?.reason).toBe("current — taking over");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("my-agents synced status overrides persist via hc label and auto-expire when raw status or turn changes", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "status-override-"));
  try {
    const rawMain = await Bun.file(
      path.join(modsDir, "my-agents/main.js"),
    ).text();
    const instrumented = `${rawMain
      .replace('from "gpui-kit"', 'from "./gpui-kit.js"')
      .replace('from "gpui-base"', 'from "./gpui-base.js"')
      .replace(
        'from "herdr"',
        'from "./herdr.js"',
      )}\nexport { encodeStatusOverride, parseStatusOverride, resolveStatusOverride, setStatusOverride };\n`;

    await Bun.write(
      path.join(tempDir, "gpui-kit.js"),
      "export class View {} export const div = () => ({}); export const image = () => ({}); export const svg = () => ({});\n",
    );
    await Bun.write(
      path.join(tempDir, "gpui-base.js"),
      "export const v_flex = () => ({}); export const h_flex = () => ({});\n",
    );
    await Bun.write(
      path.join(tempDir, "herdr.js"),
      [
        "const store = new Map();",
        "export const hcCalls = [];",
        "let hcHandler = () => Promise.resolve({ code: 0, stdout: '', stderr: '' });",
        "export const setHcHandler = (fn) => { hcHandler = fn; };",
        "export const agents = () => [];",
        "export const terminals = () => [];",
        "export const panes = () => [];",
        "export const focused = () => null;",
        "export const spaces = () => [];",
        "export const run = () => null;",
        "export const theme = () => ({});",
        "export const shared = (k) => store.get(k);",
        "export const setShared = (k, v) => store.set(k, v);",
        "export const setAgentOrder = () => null;",
        "export const openOverlay = () => null;",
        "export const closeOverlay = () => null;",
        "export const props = () => ({});",
        "export const window = () => ({ platform: 'windows' });",
        "export const layout = () => ({});",
        "export const nextCommand = () => new Promise(() => {});",
        "export const checking = () => true;",
        "export const exec = () => Promise.resolve({ code: 1, stdout: '', stderr: '' });",
        "export const hc = (args) => { hcCalls.push(args); return hcHandler(args); };",
      ].join("\n"),
    );
    await writeQuotaModule(tempDir);
    await Bun.write(
      path.join(tempDir, "initiator.js"),
      await Bun.file(path.join(modsDir, "my-spaces/initiator.js")).text(),
    );
    await Bun.write(path.join(tempDir, "main.js"), instrumented);
    await writeRegistrySubagents(tempDir);

    const runnerPath = path.join(tempDir, "runner.js");
    await Bun.write(
      runnerPath,
      [
        "import { hcCalls, setHcHandler } from './herdr.js';",
        "import { encodeStatusOverride, resolveStatusOverride, setStatusOverride } from './main.js';",
        "const agent = { address: 'karpathy/t67', status: 'blocked', since: 1000 };",
        "const term = { address: 'karpathy/t67', status: 'error', turn: 214, status_ms: 1000, labels: {} };",
        "await setStatusOverride(agent.address, 'idle', term, agent);",
        "export const optimistic = resolveStatusOverride(agent, term);",
        "const encoded = encodeStatusOverride('idle', term, agent);",
        "const syncedTerm = { ...term, labels: { 'herdr.status-override': encoded } };",
        "export const synced = resolveStatusOverride(agent, syncedTerm);",
        "export const afterRemoteReset = resolveStatusOverride(agent, term);",
        "export const afterTurn = resolveStatusOverride(agent, { ...syncedTerm, turn: 215 });",
        "export const afterRawChange = resolveStatusOverride({ ...agent, status: 'working' }, { ...syncedTerm, status: 'working' });",
        "await setStatusOverride(agent.address, null, syncedTerm, agent);",
        "export const afterReset = resolveStatusOverride(agent, syncedTerm);",
        "setHcHandler(() => Promise.resolve({ code: 1, stdout: '', stderr: 'offline' }));",
        "let failedMsg = '';",
        "try { await setStatusOverride(agent.address, 'working', term, agent); } catch (e) { failedMsg = e.message; }",
        "export const writeFailedMsg = failedMsg;",
        "export const afterFailedWrite = resolveStatusOverride(agent, term);",
        "let resolveFirst;",
        "setHcHandler(() => new Promise((r) => { resolveFirst = r; }));",
        "const firstWrite = setStatusOverride(agent.address, 'idle', term, agent).catch(() => 'failed');",
        "setHcHandler(() => Promise.resolve({ code: 0, stdout: '', stderr: '' }));",
        "await setStatusOverride(agent.address, 'done', term, agent);",
        "resolveFirst({ code: 1, stdout: '', stderr: 'late failure' });",
        "await firstWrite;",
        "export const afterStaleFailure = resolveStatusOverride(agent, term);",
        "export const recordedHc = [...hcCalls];",
      ].join("\n"),
    );

    const mod: unknown = await import(pathToFileURL(runnerPath).href);
    const ResolvedSchema = z.object({
      status: z.string().nullable(),
      forced: z.boolean(),
      staleLabel: z.boolean(),
    });
    const parsed = z
      .object({
        optimistic: ResolvedSchema,
        synced: ResolvedSchema,
        afterRemoteReset: ResolvedSchema,
        afterTurn: ResolvedSchema,
        afterRawChange: ResolvedSchema,
        afterReset: ResolvedSchema,
        writeFailedMsg: z.string(),
        afterFailedWrite: ResolvedSchema,
        afterStaleFailure: ResolvedSchema,
        recordedHc: z.array(z.array(z.string())),
      })
      .parse(mod);

    expect(parsed.optimistic).toEqual({
      status: "idle",
      forced: true,
      staleLabel: false,
    });
    expect(parsed.synced).toEqual({
      status: "idle",
      forced: true,
      staleLabel: false,
    });
    expect(parsed.afterRemoteReset).toEqual({
      status: "blocked",
      forced: false,
      staleLabel: false,
    });
    expect(parsed.afterTurn).toEqual({
      status: "blocked",
      forced: false,
      staleLabel: true,
    });
    expect(parsed.afterRawChange).toEqual({
      status: "working",
      forced: false,
      staleLabel: true,
    });
    expect(parsed.afterReset).toEqual({
      status: "blocked",
      forced: false,
      staleLabel: false,
    });
    expect(parsed.writeFailedMsg).toBe("offline");
    expect(parsed.afterFailedWrite).toEqual({
      status: "blocked",
      forced: false,
      staleLabel: false,
    });
    expect(parsed.afterStaleFailure).toEqual({
      status: "done",
      forced: true,
      staleLabel: false,
    });
    expect(parsed.recordedHc.slice(0, 2)).toEqual([
      ["label", "karpathy/t67", "herdr.status-override=idle|error|214|1000"],
      ["label", "karpathy/t67", "herdr.status-override="],
    ]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("my-agents hides each antigravity chat with its own model pool", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "agents-agy-filter-"));
  try {
    await setupMyAgentsMod(tempDir, ["atLimit", "hiddenProviderList"], "macos");
    const runnerPath = path.join(tempDir, "runner.js");
    await Bun.write(
      runnerPath,
      String.raw`
        import { shared, setShared } from './herdr.js';
        import { atLimit, hiddenProviderList } from './main.js';
        import { syncAgyPools } from './initiator.js';
        const argvOf = new Map([
          ['default', ['agy']],
          ['gemini', ['agy', '--model', 'Gemini Neon (Medium)', '--mode', 'plan']],
          ['claude', ['/bin/zsh', '-lc', 'exec agy --model claude-opus-5-6 --mode plan']],
          ['gptoss', ['agy', '--model=gpt-oss-240b']],
          ['switched', ['agy', '--model', 'Gemini Neon (Medium)']],
          ['unknown', ['agy', '--model', 'mystery-1']],
        ]);
        const chats = [...argvOf.keys()].map((address) => ({ address, app: 'antigravity' }));
        setShared('agents.fleetGraph', {
          byTerminal: { switched: { usage: { latestModel: 'Claude Opus 5.6' } } },
        });
        syncAgyPools(shared, setShared, chats, argvOf, '');
        const hidden = (...filter) => {
          setShared('agents.providerHidden', filter);
          return chats.filter((a) => atLimit(a, argvOf)).map((a) => a.address);
        };
        export const legacy = hidden('antigravity', 'claude-code');
        export const legacyList = hiddenProviderList();
        export const gemini = hidden('antigravity-gemini');
        export const thirdParty = hidden('antigravity-3p');
        export const both = hidden('antigravity-gemini', 'antigravity-3p');
      `,
    );
    const mod: unknown = await import(pathToFileURL(runnerPath).href);
    expect(mod).toMatchObject({
      legacy: [],
      legacyList: ["claude-code"],
      gemini: ["default", "gemini"],
      thirdParty: ["claude", "gptoss", "switched"],
      both: ["default", "gemini", "claude", "gptoss", "switched", "unknown"],
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("my-status backpressureSummary flags warn and high WIP thresholds", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "status-bp-test-"));
  try {
    const rawMain = await Bun.file(
      path.join(modsDir, "my-status/main.js"),
    ).text();
    const instrumented = rawMain
      .replace('from "gpui-kit"', 'from "./gpui-kit.js"')
      .replace('from "gpui-base"', 'from "./gpui-base.js"')
      .replace('from "herdr"', 'from "./herdr.js"');

    await Bun.write(
      path.join(tempDir, "gpui-kit.js"),
      "export class View {} export const div = () => ({}); export const svg = () => ({});\n",
    );
    await Bun.write(
      path.join(tempDir, "gpui-base.js"),
      "export const h_flex = () => ({}); export const v_flex = () => ({});\n",
    );
    await Bun.write(
      path.join(tempDir, "herdr.js"),
      [
        "export const spaces = () => [];",
        "export const agents = () => [];",
        "export const theme = () => ({});",
        "export const run = () => null;",
        "export const window = () => ({});",
        "export const shared = () => null;",
        "export const setShared = () => null;",
        "export const props = () => ({});",
        "export const openOverlay = () => null;",
        "export const closeOverlay = () => null;",
      ].join("\n"),
    );
    await Bun.write(
      path.join(tempDir, "quota-card.js"),
      await Bun.file(path.join(modsDir, "my-status/quota-card.js")).text(),
    );
    await Bun.write(path.join(tempDir, "main.js"), instrumented);

    const runnerPath = path.join(tempDir, "runner.js");
    await Bun.write(
      runnerPath,
      [
        "import { backpressureSummary } from './main.js';",
        "import { readGatewayKey } from './quota-card.js';",
        "const mk = (working, blocked, idle) => [",
        "  ...Array.from({ length: working }, (_, i) => ({ address: `w${i}`, status: 'working' })),",
        "  ...Array.from({ length: blocked }, (_, i) => ({ address: `b${i}`, status: 'blocked' })),",
        "  ...Array.from({ length: idle }, (_, i) => ({ address: `i${i}`, status: 'idle' })),",
        "];",
        "export const quiet = backpressureSummary(mk(2, 0, 2), {}, 4);",
        "export const warn = backpressureSummary(mk(5, 1, 1), {}, 7);",
        "export const high = backpressureSummary(mk(10, 2, 1), {}, 12);",
        "const fleetGraph = {",
        "  liveCount: 9,",
        "  subagentCount: 3,",
        "  items: [",
        "    { key: 'a:1', hcAddress: 'w0', status: 'active' },",
        "    { key: 'a:2', hcAddress: 'karpathy/t3', status: 'active' },",
        "    { key: 'a:3', hcAddress: 'karpathy/t4', status: 'active' },",
        "    { key: 'a:4', hcAddress: 'desktop/t5', status: 'active' },",
        "    { key: 'a:5', hcAddress: 'desktop/t6', status: 'active' },",
        "    { key: 'a:6', hcAddress: 'jobs/t7', status: 'blocked' },",
        "  ],",
        "};",
        "export const fleetWarn = backpressureSummary(mk(1, 0, 1), {}, 5, fleetGraph);",
        "const legacyStore = new Map([['brim.exhausted', { codex: { reason: '5h' } }]]);",
        "export const fallbackExhausted = readGatewayKey((k) => legacyStore.get(k), 'gateway.exhausted', 'brim.exhausted', {});",
      ].join("\n"),
    );

    const mod: unknown = await import(pathToFileURL(runnerPath).href);
    const Schema = z.object({
      level: z.string().nullable(),
      inFlight: z.number(),
    });
    const parsed = z
      .object({
        quiet: Schema,
        warn: Schema,
        high: Schema,
        fleetWarn: Schema.extend({
          total: z.number(),
          fleetLive: z.number(),
          fleetSubagents: z.number(),
          detail: z.string(),
        }),
        fallbackExhausted: z.record(z.string(), z.unknown()),
      })
      .parse(mod);

    expect(parsed.quiet.level).toBeNull();
    expect(parsed.warn.level).toBe("warn");
    expect(parsed.warn.inFlight).toBe(6);
    expect(parsed.high.level).toBe("high");
    expect(parsed.high.inFlight).toBe(12);
    expect(parsed.fleetWarn.level).toBe("warn");
    expect(parsed.fleetWarn.inFlight).toBe(6);
    expect(parsed.fleetWarn.total).toBe(2);
    expect(parsed.fleetWarn.fleetLive).toBe(9);
    expect(parsed.fleetWarn.fleetSubagents).toBe(3);
    expect(parsed.fleetWarn.detail).toContain(
      "2 local, 9 fleet incl. 3 subagents",
    );
    expect(parsed.fallbackExhausted).toEqual({ codex: { reason: "5h" } });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
