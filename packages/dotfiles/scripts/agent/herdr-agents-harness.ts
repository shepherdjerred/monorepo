import path from "node:path";

export const HERDR_MODS_DIR = path.join(
  import.meta.dirname,
  "../../private_dot_config/herdr-app/mods",
);

const MY_AGENTS_MODULES = [
  "quota.js",
  "registry-subagents.js",
  "fleet-graph.js",
  "machines.js",
  "initiator.js",
];

export async function setupMyAgentsMod(
  tempDir: string,
  extraMainExports = "",
): Promise<void> {
  for (const name of MY_AGENTS_MODULES) {
    await Bun.write(
      path.join(tempDir, name),
      await Bun.file(path.join(HERDR_MODS_DIR, `my-agents/${name}`)).text(),
    );
  }
  const rawMain = await Bun.file(
    path.join(HERDR_MODS_DIR, "my-agents/main.js"),
  ).text();
  const instrumented = `${rawMain
    .replace('from "gpui-kit"', 'from "./gpui-kit.js"')
    .replace('from "gpui-base"', 'from "./gpui-base.js"')
    .replace('from "herdr"', 'from "./herdr.js"')}${extraMainExports}`;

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
      "export const commands = [];",
      "let currentAgents = [];",
      "let currentTerminals = [];",
      "export const setFixtures = ({ agents: a = [], terminals: t = [] }) => { currentAgents = a; currentTerminals = t; };",
      "export const agents = () => currentAgents;",
      "export const terminals = () => currentTerminals;",
      "export const panes = () => [];",
      "export const focused = () => null;",
      "export const spaces = () => [];",
      "export const run = (name, args) => { commands.push({ name, args }); return null; };",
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
