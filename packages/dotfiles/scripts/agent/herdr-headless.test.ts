import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { HERDR_MODS_DIR, setupMyAgentsMod } from "./herdr-agents-harness.ts";

test("headlessAgents includes unattached live agent terminals and excludes shells, finished, listed, and live sub-agents", () => {
  const script = [
    "import { headlessAgents, headlessTitle } from './machines.js';",
    "import { PROVIDER, fromArgv } from './initiator.js';",
    "const all = [",
    "  {",
    "    address: 'karpathy/t1fp',",
    "    state: 'live',",
    "    status: 'working',",
    "    status_ms: 1000,",
    "    cwd: '/Users/jerred/.herdr/worktrees/monorepo/incident-inc-342',",
    "    argv: ['agy', '--model', 'gemini-4-neon-high', '-i', 'commander'],",
    "    labels: {",
    "      'agent.initiator': 'machine',",
    "      'agent.source': 'incident',",
    "      'agent.task': 'INC-342: Merge queue backlog',",
    "      'sj.usage.provider': 'antigravity',",
    "    },",
    "    report: { app: 'antigravity', title: 'Resolve INC-342' },",
    "    program: { key: 'antigravity', name: 'Antigravity', agent: true },",
    "  },",
    "  {",
    "    address: 'karpathy/t1c1',",
    "    state: 'live',",
    "    status: null,",
    "    created_ms: 500,",
    "    cwd: '/Users/jerred/.herdr/worktrees/monorepo/incident-inc-263',",
    "    argv: ['codex', '--', 'incident'],",
    "    labels: {",
    "      'agent.initiator': 'machine',",
    "      'agent.task': 'INC-263: main is red',",
    "      'sj.usage.provider': 'codex',",
    "    },",
    "  },",
    "  {",
    "    address: 'karpathy/t-sub',",
    "    state: 'live',",
    "    parent: 'karpathy/t1fp',",
    "    status: 'working',",
    "    argv: ['codex'],",
    "    labels: {},",
    "  },",
    "  {",
    "    address: 'karpathy/t-shell',",
    "    state: 'live',",
    "    status: null,",
    "    cwd: '/Users/jerred/git/monorepo',",
    "    argv: ['fish'],",
    "    labels: {},",
    "    program: { key: 'fish', name: 'fish', agent: false },",
    "  },",
    "  {",
    "    address: 'karpathy/t-child-of-shell',",
    "    state: 'live',",
    "    parent: 'karpathy/t-shell',",
    "    status: 'working',",
    "    cwd: '/Users/jerred/git/monorepo',",
    "    argv: ['codex'],",
    "    labels: { 'agent.task': 'Spawned from shell' },",
    "  },",
    "  {",
    "    address: 'karpathy/t-dead',",
    "    state: 'finished',",
    "    status: 'idle',",
    "    argv: ['codex'],",
    "    labels: { 'agent.task': 'Old incident' },",
    "  },",
    "  {",
    "    address: 't-attached',",
    "    state: 'live',",
    "    status: 'working',",
    "    argv: ['claude'],",
    "    labels: {},",
    "  },",
    "];",
    "const rows = headlessAgents({",
    "  listed: new Set(['t-attached']),",
    "  all,",
    "  focusedState: { terminal: 'karpathy/t1fp', shown: null },",
    "  providerMap: PROVIDER,",
    "  fromArgv,",
    "});",
    "const titles = [",
    "  headlessTitle({ address: 't1', labels: { 'herdr.agent-name': 'Custom', 'agent.task': 'Task' }, name: 'hc-name', cwd: '/tmp/folder' }),",
    "  headlessTitle({ address: 't1', labels: {}, cwd: '/Users/jerred/.herdr/worktrees/monorepo/incident-inc-342' }),",
    "];",
    "console.log(JSON.stringify({ rows, titles }));",
  ].join("\n");

  const proc = Bun.spawnSync(["bun", "-e", script], {
    cwd: path.join(HERDR_MODS_DIR, "my-agents"),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  expect(proc.exitCode, proc.stderr.toString()).toBe(0);
  const parsed = z
    .object({
      rows: z.array(
        z.object({
          address: z.string(),
          pane: z.null(),
          space: z.null(),
          space_name: z.string(),
          status: z.string().nullable(),
          provider: z.string().nullable(),
          title: z.string(),
          focused: z.boolean(),
          headless: z.boolean(),
        }),
      ),
      titles: z.array(z.string()),
    })
    .parse(JSON.parse(proc.stdout.toString()));

  expect(parsed.rows.map((r) => r.address)).toEqual([
    "karpathy/t1fp",
    "karpathy/t1c1",
    "karpathy/t-child-of-shell",
  ]);
  expect(parsed.rows[0]).toMatchObject({
    address: "karpathy/t1fp",
    pane: null,
    space: null,
    space_name: "INC-342: Merge queue backlog",
    status: "working",
    provider: "antigravity",
    title: "Resolve INC-342",
    focused: true,
    headless: true,
  });
  expect(parsed.rows[1]).toMatchObject({
    address: "karpathy/t1c1",
    pane: null,
    space: null,
    space_name: "INC-263: main is red",
    status: null,
    provider: "codex",
    focused: false,
    headless: true,
  });
  expect(parsed.titles).toEqual(["Custom", "incident-inc-342"]);
});

test("my-agents renders headless incident chat, clicks via terminal.peek, and groups under Background in Space sort", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "herdr-headless-ui-"));
  try {
    await setupMyAgentsMod(tempDir);
    const script = [
      "const storage = new Map();",
      "globalThis.localStorage = {",
      "  getItem: (k) => (storage.has(k) ? storage.get(k) : null),",
      "  setItem: (k, v) => storage.set(k, String(v)),",
      "  removeItem: (k) => storage.delete(k),",
      "};",
      "import Agents from './main.js';",
      "import { rendered, resetRendered } from './gpui-kit.js';",
      "import { commands, setFixtures, setShared } from './herdr.js';",
      "setFixtures({ agents: [], terminals: [{",
      "  address: 'karpathy/t1fp',",
      "  state: 'live',",
      "  status: 'working',",
      "  cwd: '/Users/jerred/.herdr/worktrees/monorepo/incident-inc-342',",
      "  argv: ['agy', '-i', 'incident'],",
      "  labels: { 'agent.initiator': 'machine', 'agent.task': 'INC-342: Merge queue backlog' },",
      "  program: { key: 'antigravity', name: 'Antigravity', agent: true },",
      "}] });",
      "const view = new Agents();",
      "view.init({}, { notify() {}, focus_handle() { return { focus() {} }; } });",
      "setShared('agents.sort', 'grouped');",
      "resetRendered();",
      "view.render();",
      "const click = rendered.clicks.get('ag-karpathy/t1fp');",
      "if (click) click({}, { stop_propagation() {}, notify() {} });",
      "console.log(JSON.stringify({ ids: rendered.ids, texts: rendered.texts, commands }));",
    ].join("\n");

    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: tempDir,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(proc.exitCode, proc.stderr.toString()).toBe(0);
    const parsed = z
      .object({
        ids: z.array(z.string()),
        texts: z.array(z.string()),
        commands: z.array(
          z.object({
            name: z.string(),
            args: z.record(z.string(), z.unknown()).optional(),
          }),
        ),
      })
      .parse(JSON.parse(proc.stdout.toString()));

    expect(parsed.ids).toContain("sp-headless");
    expect(parsed.ids).toContain("ag-karpathy/t1fp");
    expect(parsed.ids).not.toContain("takeover-karpathy/t1fp");
    expect(parsed.texts).toContain("Background");
    expect(parsed.texts).toContain("INC-342: Merge queue backlog");
    expect(parsed.texts).toContain("Auto");
    expect(parsed.commands).toEqual([
      { name: "terminal.peek", args: { terminal: "karpathy/t1fp" } },
    ]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
