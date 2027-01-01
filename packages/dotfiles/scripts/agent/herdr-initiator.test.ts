import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { z } from "zod";

const modsDir = path.join(
  import.meta.dirname,
  "../../private_dot_config/herdr-app/mods",
);

async function setupMyAgentsInitiatorMod(tempDir: string): Promise<void> {
  for (const name of [
    "quota.js",
    "registry-subagents.js",
    "fleet-graph.js",
    "machines.js",
    "initiator.js",
  ]) {
    await Bun.write(
      path.join(tempDir, name),
      await Bun.file(path.join(modsDir, `my-agents/${name}`)).text(),
    );
  }
  const rawMain = await Bun.file(
    path.join(modsDir, "my-agents/main.js"),
  ).text();
  const instrumented = `${rawMain
    .replace('from "gpui-kit"', 'from "./gpui-kit.js"')
    .replace('from "gpui-base"', 'from "./gpui-base.js"')
    .replace(
      'from "herdr"',
      'from "./herdr.js"',
    )}\nexport { isMachineTerminal, readInitiatorTab, writeInitiatorTab, summarizeInitiators, filterByInitiatorTab };\n`;

  await Bun.write(
    path.join(tempDir, "gpui-kit.js"),
    [
      "export const rendered = { ids: [], texts: [], clicks: new Map() };",
      "export function resetRendered() { rendered.ids.length = 0; rendered.texts.length = 0; rendered.clicks.clear(); }",
      "const makeEl = () => {",
      "  let currentId = null;",
      "  const proxy = new Proxy({}, {",
      "    get(_t, prop) {",
      "      if (prop === 'when') return (cond, fn) => (cond ? fn(proxy) : proxy);",
      "      if (prop === 'id') return (id) => { currentId = id; rendered.ids.push(id); return proxy; };",
      "      if (prop === 'child') return (val) => { if (typeof val === 'string') rendered.texts.push(val); return proxy; };",
      "      if (prop === 'children') return () => proxy;",
      "      if (prop === 'on_click') return (fn) => { if (currentId) rendered.clicks.set(currentId, fn); return proxy; };",
      "      return () => proxy;",
      "    },",
      "  });",
      "  return proxy;",
      "};",
      "export class View {}",
      "export const div = makeEl;",
      "export const image = makeEl;",
      "export const svg = makeEl;",
    ].join("\n"),
  );
  await Bun.write(
    path.join(tempDir, "gpui-base.js"),
    "import { div } from './gpui-kit.js'; export const v_flex = div; export const h_flex = div;\n",
  );
  await Bun.write(
    path.join(tempDir, "herdr.js"),
    [
      "const store = new Map();",
      "let currentAgents = [];",
      "let currentTerminals = [];",
      "export const setFixtures = ({ agents: a, terminals: t }) => { currentAgents = a; currentTerminals = t; };",
      "export const agents = () => currentAgents;",
      "export const terminals = () => currentTerminals;",
      "export const panes = () => [];",
      "export const focused = () => null;",
      "export const spaces = () => [];",
      "export const run = () => null;",
      "export const theme = () => ({ background: '#000', border: '#111', raised: '#222', hover: '#333', foreground: '#fff', muted: '#999', dim: '#666', blocked: '#f00', done: '#0f0', working: '#00f', chrome: '#111', selected: '#444' });",
      "export const shared = (k) => store.get(k);",
      "export const setShared = (k, v) => { store.set(k, v); return null; };",
      "export const clearShared = () => store.clear();",
      "export const setAgentOrder = () => null;",
      "export const openOverlay = () => null;",
      "export const closeOverlay = () => null;",
      "export const props = () => ({});",
      "export const window = () => ({ platform: 'macos' });",
      "export const layout = () => ({ id: 'sidebar', size: { px: 280 } });",
      "export const nextCommand = () => new Promise(() => {});",
      "export const checking = () => true;",
      "export const exec = () => Promise.resolve({ code: 1, stdout: '', stderr: '' });",
      "export const hc = () => Promise.resolve({ code: 0, stdout: '{}', stderr: '' });",
    ].join("\n"),
  );
  await Bun.write(path.join(tempDir, "main.js"), instrumented);
}

const AGENT_FIXTURE_SCRIPT = [
  "const storage = new Map();",
  "globalThis.localStorage = {",
  "  getItem: (k) => (storage.has(k) ? storage.get(k) : null),",
  "  setItem: (k, v) => storage.set(k, String(v)),",
  "  removeItem: (k) => storage.delete(k),",
  "};",
  "const tHuman = { address: 't1', state: 'live', labels: { 'agent.initiator': 'human' }, argv: ['codex'] };",
  "const tUnlabeled = { address: 't2', state: 'live', labels: {}, argv: ['claude'] };",
  "const tMachineDone = { address: 'mac/t3', state: 'live', labels: { 'agent.initiator': 'machine' }, argv: ['claude'] };",
  "const tMachineBlocked = { address: 'mac/t4', state: 'live', labels: { 'agent.initiator': 'machine' }, argv: ['codex'] };",
  "const allTerms = [tHuman, tUnlabeled, tMachineDone, tMachineBlocked];",
  "const termByAddr = new Map(allTerms.map((t) => [t.address, t]));",
  "const agentRows = [",
  "  { address: 't1', pane: 'p1', space: 's1', space_name: 'Human 1', tab: 'tb1', status: 'working', seq: 1, focused: false, pinned: false, program: { name: 'Codex' } },",
  "  { address: 't2', pane: 'p2', space: 's2', space_name: 'Human 2', tab: 'tb2', status: 'idle', seq: 2, focused: false, pinned: false, program: { name: 'Claude' } },",
  "  { address: 'mac/t3', pane: 'p3', space: 's3', space_name: 'Auto Done', tab: 'tb3', status: 'done', seq: 3, focused: false, pinned: false, program: { name: 'Claude' } },",
  "  { address: 'mac/t4', pane: 'p4', space: 's4', space_name: 'Auto Blocked', tab: 'tb4', status: 'blocked', seq: 4, focused: false, pinned: false, program: { name: 'Codex' } },",
  "];",
];

test("my-agents initiator helpers detect machine terminals, summarize counts/attention, and persist", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "agents-initiator-helpers-"),
  );
  try {
    await setupMyAgentsInitiatorMod(tempDir);
    const runnerPath = path.join(tempDir, "runner.js");
    await Bun.write(
      runnerPath,
      [
        ...AGENT_FIXTURE_SCRIPT,
        "import { shared, setShared, clearShared } from './herdr.js';",
        "import { isMachineTerminal, readInitiatorTab, writeInitiatorTab, summarizeInitiators, filterByInitiatorTab } from './main.js';",
        "export const machineChecks = [isMachineTerminal(tHuman), isMachineTerminal(tUnlabeled), isMachineTerminal(tMachineDone)];",
        "export const summaryWithBlocked = summarizeInitiators(agentRows, termByAddr);",
        "export const summaryWithDoneOnly = summarizeInitiators(agentRows.slice(0, 3), termByAddr);",
        "export const summaryWithNoAttention = summarizeInitiators(agentRows.slice(0, 2), termByAddr);",
        "export const filteredHuman = filterByInitiatorTab(agentRows, termByAddr, 'human').map((a) => a.address);",
        "export const filteredMachine = filterByInitiatorTab(agentRows, termByAddr, 'machine').map((a) => a.address);",
        "export const filteredAll = filterByInitiatorTab(agentRows, termByAddr, 'all').map((a) => a.address);",
        "export const defaultTab = readInitiatorTab(shared);",
        "writeInitiatorTab('machine', setShared);",
        "export const afterWriteShared = shared('agents.initiatorTab');",
        "export const afterWriteStorage = storage.get('agents.initiatorTab');",
        "clearShared();",
        "export const restoredFromStorage = readInitiatorTab(shared);",
      ].join("\n"),
    );

    const parsed = z
      .object({
        machineChecks: z.array(z.boolean()),
        summaryWithBlocked: z.object({
          humanCount: z.number(),
          machineCount: z.number(),
          machineAttention: z.string().nullable(),
        }),
        summaryWithDoneOnly: z.object({
          humanCount: z.number(),
          machineCount: z.number(),
          machineAttention: z.string().nullable(),
        }),
        summaryWithNoAttention: z.object({
          humanCount: z.number(),
          machineCount: z.number(),
          machineAttention: z.string().nullable(),
        }),
        filteredHuman: z.array(z.string()),
        filteredMachine: z.array(z.string()),
        filteredAll: z.array(z.string()),
        defaultTab: z.string(),
        afterWriteShared: z.string(),
        afterWriteStorage: z.string(),
        restoredFromStorage: z.string(),
      })
      .parse(await import(pathToFileURL(runnerPath).href));

    expect(parsed.machineChecks).toEqual([false, false, true]);
    expect(parsed.summaryWithBlocked).toEqual({
      humanCount: 2,
      machineCount: 2,
      machineAttention: "blocked",
    });
    expect(parsed.summaryWithDoneOnly).toEqual({
      humanCount: 2,
      machineCount: 1,
      machineAttention: "done",
    });
    expect(parsed.summaryWithNoAttention).toEqual({
      humanCount: 2,
      machineCount: 0,
      machineAttention: null,
    });
    expect(parsed.filteredHuman).toEqual(["t1", "t2"]);
    expect(parsed.filteredMachine).toEqual(["mac/t3", "mac/t4"]);
    expect(parsed.filteredAll).toEqual(["t1", "t2", "mac/t3", "mac/t4"]);
    expect(parsed.defaultTab).toBe("all");
    expect(parsed.afterWriteShared).toBe("machine");
    expect(parsed.afterWriteStorage).toBe("machine");
    expect(parsed.restoredFromStorage).toBe("machine");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("my-agents renders segmented All/Human/Machine strip, Auto pills in All, and Machine dot in Human", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "agents-initiator-render-"),
  );
  try {
    await setupMyAgentsInitiatorMod(tempDir);
    const runnerPath = path.join(tempDir, "runner.js");
    await Bun.write(
      runnerPath,
      [
        ...AGENT_FIXTURE_SCRIPT,
        "import { rendered, resetRendered } from './gpui-kit.js';",
        "import { setFixtures, shared, setShared } from './herdr.js';",
        "import Agents, { writeInitiatorTab } from './main.js';",
        "setFixtures({ agents: agentRows, terminals: allTerms });",
        "const view = new Agents();",
        "view.init({}, { focus_handle: () => ({ focus() {} }) });",
        "writeInitiatorTab('all', setShared);",
        "resetRendered();",
        "view.render();",
        "export const allIds = [...rendered.ids];",
        "export const allTexts = [...rendered.texts];",
        "rendered.clicks.get('ag-tab-human')?.({}, { notify() {} });",
        "export const clickedTab = shared('agents.initiatorTab');",
        "resetRendered();",
        "view.render();",
        "export const humanIds = [...rendered.ids];",
        "export const humanTexts = [...rendered.texts];",
        "writeInitiatorTab('machine', setShared);",
        "resetRendered();",
        "view.render();",
        "export const machineIds = [...rendered.ids];",
        "export const machineTexts = [...rendered.texts];",
      ].join("\n"),
    );

    const parsed = z
      .object({
        allIds: z.array(z.string()),
        allTexts: z.array(z.string()),
        clickedTab: z.string(),
        humanIds: z.array(z.string()),
        humanTexts: z.array(z.string()),
        machineIds: z.array(z.string()),
        machineTexts: z.array(z.string()),
      })
      .parse(await import(pathToFileURL(runnerPath).href));

    expect(parsed.allIds).toEqual(
      expect.arrayContaining([
        "ag-initiator-tabs",
        "ag-tab-all",
        "ag-tab-human",
        "ag-tab-machine",
        "ag-t1",
        "ag-t2",
        "ag-mac/t3",
        "ag-mac/t4",
      ]),
    );
    expect(parsed.allIds).not.toContain("ag-tab-machine-dot");
    expect(parsed.allTexts.filter((t) => t === "Auto")).toHaveLength(2);

    expect(parsed.clickedTab).toBe("human");
    expect(parsed.humanIds).toContain("ag-tab-machine-dot");
    expect(parsed.humanIds).toEqual(expect.arrayContaining(["ag-t1", "ag-t2"]));
    expect(parsed.humanIds).not.toContain("ag-mac/t3");
    expect(parsed.humanIds).not.toContain("ag-mac/t4");
    expect(parsed.humanTexts).not.toContain("Auto");

    expect(parsed.machineIds).not.toContain("ag-tab-machine-dot");
    expect(parsed.machineIds).toEqual(
      expect.arrayContaining(["ag-mac/t3", "ag-mac/t4"]),
    );
    expect(parsed.machineIds).not.toContain("ag-t1");
    expect(parsed.machineIds).not.toContain("ag-t2");
    expect(parsed.machineTexts).not.toContain("Auto");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("my-spaces syncs space visibility with shared agents.initiatorTab", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "spaces-initiator-test-"),
  );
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
      )}\nexport { matchesInitiatorTab };\n`;

    const writeFixtures = async (entries: Record<string, string>) => {
      for (const [name, body] of Object.entries(entries)) {
        await Bun.write(path.join(tempDir, name), body);
      }
    };
    const noop = "() => null";
    const herdrStub = [
      "const store = new Map();",
      "let fx = { spaces: [], panes: [], terminals: [] };",
      "export const setFixtures = (next) => { fx = next; };",
      "export const spaces = () => fx.spaces, panes = () => fx.panes, terminals = () => fx.terminals;",
      "export const machines = () => [];",
      `export const run = ${noop}, props = () => ({}), theme = () => ({}), layout = () => ({});`,
      `export const openOverlay = ${noop}, closeOverlay = ${noop}, watchFolder = ${noop};`,
      "export const exec = async () => ({ code: 0, stdout: '', stderr: '' });",
      "export const hc = async () => ({ code: 0, stdout: '{}', stderr: '' });",
      "export const home = () => '/Users/jerred', readTextFile = async () => null;",
      "export const notify = () => '';",
      "export const shared = (k) => store.get(k), setShared = (k, v) => { store.set(k, v); return null; };",
      "export const window = () => ({ platform: 'macos' }), checking = () => true;",
    ].join("\n");
    const runnerScript = [
      "globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };",
      "import { setFixtures, setShared } from './herdr.js';",
      "import Spaces from './main.js';",
      "const sp = [",
      "  { id: 'sp-human', name: 'Human', folder: '/a', machine: null, active: false, tabs: [{ id: 'tb-h' }] },",
      "  { id: 'sp-machine', name: 'Machine', folder: '/b', machine: null, active: false, tabs: [{ id: 'tb-m' }] },",
      "  { id: 'sp-machine-active', name: 'Focused Machine', folder: '/c', machine: null, active: true, tabs: [{ id: 'tb-ma' }] },",
      "  { id: 'sp-mixed', name: 'Mixed', folder: '/d', machine: null, active: false, tabs: [{ id: 'tb-mix' }] },",
      "  { id: 'sp-empty', name: 'Empty', folder: '/e', machine: null, active: false, tabs: [{ id: 'tb-e' }] },",
      "];",
      "const ps = [",
      "  { pane: 'p1', tab: 'tb-h', terminal: 't-h' },",
      "  { pane: 'p2', tab: 'tb-m', terminal: 't-m' },",
      "  { pane: 'p3', tab: 'tb-ma', terminal: 't-ma' },",
      "  { pane: 'p4', tab: 'tb-mix', terminal: 't-mix-h' },",
      "  { pane: 'p5', tab: 'tb-mix', terminal: 't-mix-m' },",
      "];",
      "const ts = [",
      "  { address: 't-h', state: 'live', labels: { 'agent.initiator': 'human' } },",
      "  { address: 't-m', state: 'live', labels: { 'agent.initiator': 'machine' } },",
      "  { address: 't-ma', state: 'live', labels: { 'agent.initiator': 'machine' } },",
      "  { address: 't-mix-h', state: 'live', labels: {} },",
      "  { address: 't-mix-m', state: 'live', labels: { 'agent.initiator': 'machine' } },",
      "];",
      "setFixtures({ spaces: sp, panes: ps, terminals: ts });",
      "const view = new Spaces();",
      "view.init({}, {});",
      "setShared('agents.initiatorTab', 'all');",
      "export const allOrder = view.ordered().map((r) => r.w.id);",
      "setShared('agents.initiatorTab', 'human');",
      "export const humanOrder = view.ordered().map((r) => r.w.id);",
      "setShared('agents.initiatorTab', 'machine');",
      "export const machineOrder = view.ordered().map((r) => r.w.id);",
    ].join("\n");
    const awake = await Bun.file(
      path.join(modsDir, "my-spaces/awake.js"),
    ).text();
    await writeFixtures({
      "gpui-kit.js":
        "export class View {} export const div = () => ({}); export const svg = () => ({});\n",
      "gpui-base.js":
        "export const v_flex = () => ({}); export const h_flex = () => ({});\n",
      "herdr.js": herdrStub,
      "awake.js": awake.replace('from "herdr"', 'from "./herdr.js"'),
      "git.js": await Bun.file(path.join(modsDir, "my-spaces/git.js")).text(),
      "initiator.js": await Bun.file(
        path.join(modsDir, "my-spaces/initiator.js"),
      ).text(),
      "main.js": instrumented,
      "runner.js": runnerScript,
    });
    const runnerPath = path.join(tempDir, "runner.js");

    const parsed = z
      .object({
        allOrder: z.array(z.string()),
        humanOrder: z.array(z.string()),
        machineOrder: z.array(z.string()),
      })
      .parse(await import(pathToFileURL(runnerPath).href));

    expect(parsed.allOrder).toEqual([
      "sp-human",
      "sp-machine",
      "sp-machine-active",
      "sp-mixed",
      "sp-empty",
    ]);
    expect(parsed.humanOrder).toEqual([
      "sp-human",
      "sp-machine-active",
      "sp-mixed",
      "sp-empty",
    ]);
    expect(parsed.machineOrder).toEqual([
      "sp-machine",
      "sp-machine-active",
      "sp-mixed",
    ]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
