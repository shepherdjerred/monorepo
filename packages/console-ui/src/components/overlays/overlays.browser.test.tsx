import { act } from "react";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { CircleIcon } from "lucide-react";
import { Button } from "@shepherdjerred/console-ui/components/button.tsx";
import {
  CommandPaletteSearch,
  createCommandPaletteStore,
  type CommandPaletteItem,
} from "@shepherdjerred/console-ui/components/command-palette.tsx";
import {
  closingFocus,
  Dialog,
} from "@shepherdjerred/console-ui/components/dialog.tsx";
import { isComposing } from "@shepherdjerred/console-ui/components/keyboard/composition.ts";
import {
  ContextMenu,
  type ContextMenuOpenDetails,
} from "@shepherdjerred/console-ui/components/overlays/context-menu.tsx";
import {
  Menu,
  MenuItem,
  Submenu,
} from "@shepherdjerred/console-ui/components/overlays/menu.tsx";
import {
  Popover,
  type PopoverOpenChangeDetails,
} from "@shepherdjerred/console-ui/components/overlays/popover.tsx";
import { createDomMount } from "@shepherdjerred/console-ui/testing/dom.ts";

/*
 * Behaviour Tracker relies on, in a DOM. Positioning and focus need a real
 * browser (Hub's kit specs and Tracker's suite); jsdom covers what renders
 * and which events reach the app.
 */

const mount = createDomMount();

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
  test("leaves an excluded handle's context menu alone while preserving the row menu", () => {
    const opened =
      vi.fn<(open: boolean, details: ContextMenuOpenDetails) => void>();
    const page = mount(
      <ContextMenu
        label="Actions"
        targets="[data-row-id]"
        exclude=".drag-handle"
        onOpenChange={opened}
        menu={<MenuItem>Copy ID</MenuItem>}
      >
        <div data-row-id="AI-1">
          <button type="button" className="drag-handle">
            <span>Drag</span>
          </button>
          <span>Issue</span>
        </div>
      </ContextMenu>,
    );
    const handleEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      page.querySelector(".drag-handle span")?.dispatchEvent(handleEvent);
    });
    expect(opened).not.toHaveBeenCalled();
    expect(handleEvent.defaultPrevented).toBe(false);
    const row = page.querySelector("[data-row-id]");
    act(() => {
      row?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
    expect(opened).toHaveBeenCalledWith(true, { target: row, touch: false });
  });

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

/** Where the finger presses, and so where the lift's mouse events land. */
const PRESSED = { clientX: 40, clientY: 40 };

/** The mouse events a browser emulates at a point, as a finger lifts. */
function emulateMouse(
  target: Element,
  point: { readonly clientX: number; readonly clientY: number },
): void {
  for (const type of [
    "mouseover",
    "mousemove",
    "mousedown",
    "mouseup",
    "click",
  ]) {
    target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, ...point }),
    );
  }
}

/** Presses until the menu opens, and returns its submenu's trigger. */
function longPress(): HTMLElement {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const page = mount(
    <ContextMenu
      label="Actions"
      menu={
        <Submenu label="Priority">
          <MenuItem>Urgent</MenuItem>
        </Submenu>
      }
    >
      <p>AI-1</p>
    </ContextMenu>,
  );
  const row = page.querySelector("p");
  if (row === null) throw new Error("no row");
  const touch = new Touch({ identifier: 1, target: row, ...PRESSED });
  act(() => {
    row.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerType: "touch",
        ...PRESSED,
      }),
    );
    row.dispatchEvent(
      new TouchEvent("touchstart", {
        bubbles: true,
        cancelable: true,
        touches: [touch],
      }),
    );
    vi.advanceTimersByTime(500);
  });
  const trigger = document.querySelector<HTMLElement>(
    '[role="menuitem"][aria-haspopup="menu"]',
  );
  if (trigger === null) throw new Error("no submenu trigger");
  return trigger;
}

describe("ContextMenu opened by a long press", () => {
  test("lifting the finger over a submenu's row leaves it closed", () => {
    const trigger = longPress();
    act(() => {
      emulateMouse(trigger, PRESSED);
      vi.advanceTimersByTime(1000);
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  test("a mouse moved elsewhere on the menu still opens a submenu", () => {
    const trigger = longPress();
    act(() => {
      emulateMouse(trigger, PRESSED);
      vi.advanceTimersByTime(1000);
      trigger.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: PRESSED.clientX + 60,
          clientY: PRESSED.clientY + 60,
        }),
      );
      vi.advanceTimersByTime(1000);
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });
});

/** An opener, another button, and a popup holding a button. */
function elements() {
  const opener = document.createElement("button");
  const elsewhere = document.createElement("button");
  const popup = document.createElement("div");
  const inside = document.createElement("button");
  popup.append(inside);
  document.body.append(opener, elsewhere, popup);
  return { opener, elsewhere, popup, inside };
}

describe("closingFocus", () => {
  test("returns focus to the element that opened the dialog", () => {
    const { opener, popup, inside } = elements();
    expect(closingFocus(opener, inside, popup)).toBe(opener);
    // The popup turns inert as it fades out, which leaves focus on the body.
    expect(closingFocus(opener, document.body, popup)).toBe(opener);
  });

  test("leaves focus where it was moved while the dialog faded out", () => {
    const { opener, elsewhere, popup } = elements();
    expect(closingFocus(opener, elsewhere, popup)).toBe(false);
  });

  test("moves nothing when the page itself had focus", () => {
    const { popup, inside } = elements();
    expect(closingFocus(document.body, inside, popup)).toBe(false);
  });

  test("falls back to Base UI's default for a trigger or a removed opener", () => {
    const { opener, popup, inside } = elements();
    expect(closingFocus(null, inside, popup)).toBe(true);
    opener.remove();
    expect(closingFocus(opener, inside, popup)).toBe(true);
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

  test("closes from the X, Escape and an outside click", () => {
    const changed = vi.fn();
    mount(<Dialog title="New issue" open onOpenChange={changed} />);
    for (const dismiss of [clickClose, pressEscape, clickOutside]) {
      changed.mockClear();
      act(dismiss);
      expect(changed).toHaveBeenCalledWith(false);
    }
  });

  test("blocks the X, Escape and an outside click together", () => {
    const changed = vi.fn();
    mount(
      <Dialog title="New issue" open closeDisabled onOpenChange={changed} />,
    );
    expect(closeButton().disabled).toBe(true);
    for (const dismiss of [clickClose, pressEscape, clickOutside]) {
      act(dismiss);
    }
    expect(changed).not.toHaveBeenCalled();
    expect(document.querySelector(".ui-dialog")).not.toBeNull();
  });
});

function closeButton(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    '.ui-dialog [aria-label="Close"]',
  );
  if (button === null) throw new Error("no close button");
  return button;
}

function clickClose(): void {
  closeButton().click();
}

function pressEscape(): void {
  document
    .querySelector(".ui-dialog")
    ?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
}

function clickOutside(): void {
  const backdrop = document.querySelector<HTMLElement>(".ui-backdrop");
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
    backdrop?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  }
  backdrop?.click();
}

describe("Popover", () => {
  test("names why it closes, so Escape can step back inside it", () => {
    const changed =
      vi.fn<(open: boolean, details: PopoverOpenChangeDetails) => void>();
    changed.mockImplementation((_open, details) => {
      details.cancel();
    });
    mount(
      <Popover
        trigger={<Button>Filter</Button>}
        label="Filter issues"
        open
        onOpenChange={changed}
      >
        <input aria-label="Filter by" />
      </Popover>,
    );
    const input = document.querySelector("input");
    act(() => {
      input?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(changed).toHaveBeenCalledWith(
      false,
      expect.objectContaining({ reason: "escape-key" }),
    );
    expect(
      document.querySelector('[aria-label="Filter issues"]'),
    ).not.toBeNull();
  });
});

/** An open palette with one issue that links to its page. */
function palette(onSelect: (item: CommandPaletteItem) => void) {
  const store = createCommandPaletteStore(null);
  store.setOpen(true);
  mount(
    <CommandPaletteSearch
      store={store}
      label="Search"
      query=""
      onQueryChange={vi.fn()}
      onSelect={onSelect}
      sections={[
        {
          heading: "Issues",
          items: [
            { id: "AI-1", label: "Fix it", icon: CircleIcon, href: "/AI-1" },
          ],
        },
      ]}
    />,
  );
  return store;
}

describe("CommandPaletteSearch", () => {
  test("an option with href is a link that ⌘ or Ctrl click opens elsewhere", () => {
    const selected = vi.fn<(item: CommandPaletteItem) => void>();
    const store = palette(selected);
    const option = document.querySelector('a[role="option"]');
    expect(option?.getAttribute("href")).toBe("/AI-1");
    // What the palette left for the browser; jsdom itself cannot follow it.
    const leftToBrowser: boolean[] = [];
    const follow = (event: MouseEvent): void => {
      leftToBrowser.push(!event.defaultPrevented);
      event.preventDefault();
    };
    document.addEventListener("click", follow);
    onTestFinished(() => {
      document.removeEventListener("click", follow);
    });
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
      act(() => {
        option?.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            ...modifier,
          }),
        );
      });
    }
    // The browser follows the link into a new tab; the palette stays.
    expect(leftToBrowser).toEqual([true, true]);
    expect(store.isOpen()).toBe(true);
    expect(selected).not.toHaveBeenCalled();
  });

  test("a plain click on a linked option chooses it in place", () => {
    const store = palette(vi.fn());
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      document.querySelector('a[role="option"]')?.dispatchEvent(click);
    });
    expect(click.defaultPrevented).toBe(true);
    expect(store.isOpen()).toBe(false);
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
