// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Button } from "@shepherdjerred/console-ui/components/button.tsx";
import { Dialog } from "@shepherdjerred/console-ui/components/dialog.tsx";
import { isComposing } from "@shepherdjerred/console-ui/components/keyboard/composition.ts";
import {
  ContextMenu,
  type ContextMenuOpenDetails,
} from "@shepherdjerred/console-ui/components/overlays/context-menu.tsx";
import {
  Menu,
  MenuItem,
} from "@shepherdjerred/console-ui/components/overlays/menu.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/*
 * Behaviour Tracker relies on, in a DOM. Positioning and focus need a real
 * browser (Hub's kit specs and Tracker's suite); jsdom covers what renders
 * and which events reach the app.
 */

let root: Root | undefined;
let host: HTMLElement | undefined;

function mount(node: ReactNode): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
  return host;
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  document.body.replaceChildren();
});

describe("MenuItem", () => {
  test("takes an app's icon element and shows a check for the current value", () => {
    mount(
      <Menu trigger={<Button>Status</Button>} open>
        <MenuItem icon={<svg data-testid="glyph" />} checked>
          In progress
        </MenuItem>
        <MenuItem>Done</MenuItem>
      </Menu>,
    );
    const [current, other] = document.querySelectorAll(".ui-menu-item");
    expect(current?.getAttribute("role")).toBe("menuitem");
    expect(
      current?.querySelector('.ui-menu-icon[data-slot] [data-testid="glyph"]'),
    ).not.toBeNull();
    expect(current?.querySelector(".ui-menu-check")).not.toBeNull();
    expect(other?.querySelector(".ui-menu-check")).toBeNull();
  });
});

/** A list whose rows share one context menu, with a gap between rows. */
function rows(
  onOpenChange: (open: boolean, details: ContextMenuOpenDetails) => void,
): HTMLElement {
  return mount(
    <ContextMenu
      label="Actions"
      targets="[data-row-id]"
      onOpenChange={onOpenChange}
      menu={<MenuItem>Copy ID</MenuItem>}
    >
      <p data-row-id="AI-1">AI-1</p>
      <p id="gap">between rows</p>
    </ContextMenu>,
  );
}

describe("ContextMenu with targets", () => {
  test("opens on a row and names it", () => {
    const opened =
      vi.fn<(open: boolean, details: ContextMenuOpenDetails) => void>();
    const page = rows(opened);
    const row = page.querySelector("[data-row-id]");
    act(() => {
      row?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
    expect(opened).toHaveBeenCalledWith(true, { target: row, touch: false });
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  });

  test("leaves the browser's own menu away from every row", () => {
    const opened =
      vi.fn<(open: boolean, details: ContextMenuOpenDetails) => void>();
    const page = rows(opened);
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      page.querySelector("#gap")?.dispatchEvent(event);
    });
    expect(opened).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });
});

describe("Dialog", () => {
  test("a form dialog may leave out the actions row", () => {
    mount(
      <Dialog title="New issue" open onOpenChange={vi.fn()}>
        <form>
          <button type="submit">Create</button>
        </form>
      </Dialog>,
    );
    const dialog = document.querySelector(".ui-dialog");
    expect(dialog?.querySelector("form")).not.toBeNull();
    expect(dialog?.querySelector(".ui-dialog-actions")).toBeNull();
  });
});

describe("isComposing", () => {
  test("counts a keydown during or just after a composition", () => {
    const composing = new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
    });
    expect(isComposing(composing)).toBe(true);
    const end = new CompositionEvent("compositionend", { bubbles: true });
    document.body.dispatchEvent(end);
    // Safari clears isComposing before the confirming keydown.
    expect(
      isComposing({ isComposing: false, timeStamp: end.timeStamp + 10 }),
    ).toBe(true);
    expect(
      isComposing({ isComposing: false, timeStamp: end.timeStamp + 100 }),
    ).toBe(false);
  });
});
