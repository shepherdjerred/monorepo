import { expect, test, vi } from "vitest";
import Menu from "../../private_dot_config/herdr-app/mods/my-menu/main.js";

const { labels, overlay, props, element } = vi.hoisted(() => {
  const labels = [];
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
  return { labels, overlay: vi.fn(), props: vi.fn(), element };
});

vi.mock("gpui-kit", () => ({ View: class {}, div: element, svg: element }));
vi.mock("gpui-base", () => ({ v_flex: element, h_flex: element }));
vi.mock("herdr", () => ({
  props,
  theme: () => ({}),
  keys: () => [],
  spaces: () => [],
  terminals: () => [
    { address: "mac/t1", state: "live", status: "working", argv: ["codex"] },
  ],
  panes: () => [{ pane: "p1", terminal: "mac/t1", status: "working" }],
  machines: () => [{ name: null }, { name: "mac" }],
  agents: () => [],
  shared: () => null,
  closeOverlay: vi.fn(),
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
