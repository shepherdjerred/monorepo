import { expect, test, vi } from "vitest";
import Menu from "../../private_dot_config/herdr-app/mods/my-menu/main.js";

const {
  labels,
  overlay,
  closeOverlayFn,
  props,
  sharedStore,
  runFn,
  execFn,
  hcFn,
  notifyFn,
  terminalList,
  element,
} = vi.hoisted(() => {
  const labels = [];
  const sharedStore = new Map();
  const terminalList = {
    value: [
      { address: "mac/t1", state: "live", status: "working", argv: ["codex"] },
    ],
  };
  // Capture the labels emitted by the menu's native element builder.
  const element = () =>
    new Proxy(
      {},
      {
        get: (_target, method, view) => (value) => {
          if (method === "child" && typeof value === "string")
            labels.push(value);
          return view;
        },
      },
    );
  return {
    labels,
    overlay: vi.fn(),
    closeOverlayFn: vi.fn(),
    props: vi.fn(),
    sharedStore,
    runFn: vi.fn(),
    execFn: vi.fn(() => Promise.resolve({ code: 0, stdout: "", stderr: "" })),
    hcFn: vi.fn(() => Promise.resolve({ code: 0, stdout: "", stderr: "" })),
    notifyFn: vi.fn(),
    terminalList,
    element,
  };
});

vi.mock("gpui-kit", () => ({ View: class {}, div: element, svg: element }));
vi.mock("gpui-base", () => ({ v_flex: element, h_flex: element }));
vi.mock("herdr", () => ({
  props,
  theme: () => ({}),
  keys: () => [],
  spaces: () => [],
  terminals: () => terminalList.value,
  panes: () => [{ pane: "p1", terminal: "mac/t1", status: "working" }],
  machines: () => [{ name: null }, { name: "mac" }],
  agents: () => [],
  shared: (k) => sharedStore.get(k) ?? null,
  setShared: (k, v) => sharedStore.set(k, v),
  run: runFn,
  exec: execFn,
  hc: hcFn,
  notify: notifyFn,
  window: () => ({ platform: "macos" }),
  closeOverlay: closeOverlayFn,
  openOverlay: overlay,
}));

const address = "mac/t1";
test.each([
  ["pane", { pane: "p1", terminal: address }, "Close pane"],
  ["agent", { address }, "Close agent"],
  ["subagent", { address, hasPane: true }, "Park under parent"],
])(
  "Codex %s menu offers takeover and omits restarts",
  (tab, target, action) => {
    props.mockReturnValue({ tab, target });
    labels.length = 0;
    new Menu().render();
    expect(labels).toEqual(
      expect.arrayContaining(["Take over…", "Move to machine…", action]),
    );
    expect(labels.join(" ")).not.toMatch(/restart|interrupt/i);
  },
);

test("renaming a parked agent and confirming its closure still target that agent", () => {
  props.mockReturnValue({ tab: "agent", target: { address } });
  const menu = new Menu();
  menu.choose(["Rename agent", "agent.rename", { address }]);
  expect(overlay).toHaveBeenLastCalledWith(
    expect.objectContaining({
      mod: "my-menu",
      props: { tab: "rename-agent", address, value: address },
    }),
  );
  menu.choose(["Close agent", "terminal.kill", { terminal: address }]);
  expect(overlay).toHaveBeenLastCalledWith(
    expect.objectContaining({
      mod: "confirm",
      props: expect.objectContaining({
        command: { name: "terminal.kill", args: { terminal: address } },
      }),
    }),
  );
});

test("agent menu omits Hub, Graph, and worktree items while keeping top linked ref", () => {
  sharedStore.set("agents.fleetGraph", {
    byTerminal: {
      "mac/t1": {
        key: "codex:abc",
        topLinks: [
          {
            kind: "pr",
            refId: "shepherdjerred/monorepo#6590",
            url: "https://github.com/shepherdjerred/monorepo/pull/6590",
          },
        ],
      },
    },
  });
  props.mockReturnValue({ tab: "agent", target: { address, pane: "p1" } });
  labels.length = 0;
  const menu = new Menu();
  menu.render();
  expect(labels).toContain("Open #6590");
  expect(labels).not.toContain("Open in Hub");
  expect(labels).not.toContain("Open Graph panel");
  expect(labels).not.toContain("New worktree");
  expect(labels).not.toContain("Remove worktree");

  execFn.mockClear();
  menu.choose([
    "Open #6590",
    "open.url",
    { url: "https://github.com/shepherdjerred/monorepo/pull/6590" },
  ]);
  expect(execFn).toHaveBeenCalledWith("open", [
    "https://github.com/shepherdjerred/monorepo/pull/6590",
  ]);
  sharedStore.clear();
});

test("machine-initiated terminal menu offers Take over (mark human) and labels it human", () => {
  const original = terminalList.value;
  try {
    // Human/unlabeled terminal does not show the item.
    props.mockReturnValue({
      tab: "agent",
      target: { address },
      overlay: "ov1",
    });
    labels.length = 0;
    new Menu().render();
    expect(labels).not.toContain("Take over (mark human)");

    // Machine-initiated terminal shows the item and runs hc label + closeOverlay.
    terminalList.value = [
      {
        address: "mac/t1",
        state: "live",
        status: "working",
        argv: ["codex"],
        labels: { "agent.initiator": "machine" },
      },
    ];
    props.mockReturnValue({
      tab: "agent",
      target: { address },
      overlay: "ov2",
    });
    labels.length = 0;
    const menu = new Menu();
    menu.render();
    expect(labels).toContain("Take over (mark human)");

    hcFn.mockClear();
    closeOverlayFn.mockClear();
    menu.choose(["Take over (mark human)", "agent.mark_human", { address }]);
    expect(closeOverlayFn).toHaveBeenCalledWith("ov2");
    expect(hcFn).toHaveBeenCalledWith([
      "label",
      address,
      "agent.initiator=human",
    ]);
  } finally {
    terminalList.value = original;
  }
});
