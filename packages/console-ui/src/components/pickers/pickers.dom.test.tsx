// @vitest-environment jsdom
import { act, useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { Popover } from "@shepherdjerred/console-ui/components/overlays/popover.tsx";
import { Combobox } from "@shepherdjerred/console-ui/components/pickers/combobox.tsx";
import type { PickerOptions } from "@shepherdjerred/console-ui/components/pickers/options.tsx";
import { createDomMount } from "@shepherdjerred/console-ui/testing/dom.ts";

/*
 * Pickers Tracker opens at a row, a menu item or a shortcut's target. jsdom
 * covers what renders and which values reach the app; positioning and
 * focus are covered by Tracker's browser suite.
 */

const mount = createDomMount();

function anchorButton(): HTMLButtonElement {
  const anchor = document.createElement("button");
  anchor.textContent = "Assignee";
  document.body.append(anchor);
  return anchor;
}

function press(target: Element | null, key: string): void {
  act(() => {
    target?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

function click(target: Element | null | undefined): void {
  act(() => {
    target?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  });
}

function option(name: string): Element | undefined {
  return [...document.querySelectorAll('[role="option"]')].find((element) =>
    element.textContent.includes(name),
  );
}

const PEOPLE: PickerOptions = [
  { value: "me", label: "Assign to me", detail: "human:jerred" },
  { value: "", label: "Unassigned" },
  { value: "ops", label: "Ops agent" },
];

describe("Popover at an anchor", () => {
  test("opens with no trigger of its own and names itself", () => {
    const anchor = anchorButton();
    const changed = vi.fn<(open: boolean) => void>();
    mount(
      <Popover
        anchor={anchor}
        label="Due date of AI-1"
        open
        onOpenChange={changed}
      >
        <input aria-label="Due date" />
      </Popover>,
    );
    const panel = document.querySelector('[aria-label="Due date of AI-1"]');
    expect(panel?.getAttribute("role")).toBe("dialog");
    // Only the anchor the app passed is a button; the popover drew none.
    expect(document.querySelectorAll("button")).toHaveLength(1);
    press(document.querySelector("input"), "Escape");
    expect(changed).toHaveBeenCalledWith(
      false,
      expect.objectContaining({ reason: "escape-key" }),
    );
  });
});

describe("Combobox at an anchor", () => {
  test("single: a search line and the app's rows, with a note and a digit each", () => {
    mount(
      <Combobox
        anchor={anchorButton()}
        label="Assignee of AI-1"
        open
        onOpenChange={vi.fn()}
        value=""
        onValueChange={vi.fn()}
        options={PEOPLE}
        numbered
      />,
    );
    const search = document.querySelector('[role="combobox"]');
    expect(search?.getAttribute("aria-label")).toBe("Assignee of AI-1");
    expect(document.querySelector("[data-combobox]")).not.toBeNull();
    expect(
      option("Assign to me")?.querySelector(".ui-menu-detail")?.textContent,
    ).toBe("human:jerred");
    const digits = [...document.querySelectorAll(".ui-menu-digit")].map(
      (digit) => digit.textContent,
    );
    expect(digits).toEqual(["1", "2", "3"]);
    expect(option("Unassigned")?.getAttribute("aria-selected")).toBe("true");
  });

  test("with nothing typed, a digit chooses that row and closes", () => {
    const chosen = vi.fn<(value: string) => void>();
    const changed = vi.fn<(open: boolean) => void>();
    mount(
      <Combobox
        anchor={anchorButton()}
        label="Assignee of AI-1"
        open
        onOpenChange={changed}
        value="me"
        onValueChange={chosen}
        options={PEOPLE}
        numbered
      />,
    );
    press(document.querySelector('[role="combobox"]'), "2");
    expect(chosen).toHaveBeenCalledWith("");
    expect(changed).toHaveBeenCalledWith(false);
  });

  test("lists exactly what a function of the query returns", () => {
    const query = vi.fn((typed: string) =>
      typed === "" ? PEOPLE : [{ value: "ops", label: "Ops agent" }],
    );
    mount(
      <Combobox
        anchor={anchorButton()}
        label="Assignee of AI-1"
        open
        onOpenChange={vi.fn()}
        value={null}
        onValueChange={vi.fn()}
        options={query}
      />,
    );
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(3);
    expect(query).toHaveBeenCalledWith("");
  });

  test("multiple: toggles values, sets a mixed one, and stays open", () => {
    const changed = vi.fn<(values: string[]) => void>();
    const opened = vi.fn<(open: boolean) => void>();
    mount(
      <Combobox
        multiple
        anchor={anchorButton()}
        label="Labels of 2 issues"
        open
        onOpenChange={opened}
        value={["bug"]}
        mixed={["feature"]}
        onValueChange={changed}
        options={[
          { value: "bug", label: "bug" },
          { value: "feature", label: "feature" },
        ]}
      />,
    );
    expect(option("feature")?.querySelector("[data-mixed]")).not.toBeNull();
    click(option("feature"));
    expect(changed).toHaveBeenLastCalledWith(["bug", "feature"]);
    click(option("bug"));
    expect(changed).toHaveBeenLastCalledWith([]);
    expect(opened).not.toHaveBeenCalledWith(false);
  });

  test("a group's more row unfolds it without choosing or closing", () => {
    const shown = vi.fn();
    const chosen = vi.fn<(value: string) => void>();
    const opened = vi.fn<(open: boolean) => void>();
    mount(
      <Combobox
        anchor={anchorButton()}
        label="Assignee of AI-1"
        open
        onOpenChange={opened}
        value={null}
        onValueChange={chosen}
        options={[
          {
            label: "Claude",
            options: [{ value: "claude:1", label: "Session 1" }],
            more: { label: "4 more Claude sessions", onShow: shown },
          },
        ]}
      />,
    );
    click(option("4 more Claude sessions"));
    expect(shown).toHaveBeenCalledOnce();
    expect(chosen).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalledWith(false);
  });
});

describe("Combobox with free text", () => {
  test("what is typed is the value; a chosen suggestion fills in its value", async () => {
    vi.useFakeTimers();
    const typed = vi.fn<(value: string) => void>();
    const picked = vi.fn<(value: string) => void>();
    const load = vi.fn(() =>
      Promise.resolve([
        { value: "AI-2", label: "AI-2 Make uploads resumable" },
      ]),
    );
    function Field(): React.JSX.Element {
      const [value, setValue] = useState("");
      return (
        <Combobox
          freeText
          label="Issue"
          value={value}
          onValueChange={(next: string) => {
            typed(next);
            setValue(next);
          }}
          onPick={picked}
          loadOptions={load}
        />
      );
    }
    mount(<Field />);
    const input = document.querySelector("input");
    expect(input?.getAttribute("role")).toBe("combobox");
    act(() => {
      if (input === null) return;
      input.focus();
      // The prototype's setter, so React sees a change it did not make.
      Reflect.set(HTMLInputElement.prototype, "value", "uploads", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(typed).toHaveBeenLastCalledWith("uploads");
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(load).toHaveBeenCalledWith("uploads", expect.any(AbortSignal));
    vi.useRealTimers();
    press(input, "ArrowDown");
    expect(option("Make uploads resumable")).toBeDefined();
    click(option("Make uploads resumable"));
    expect(picked).toHaveBeenCalledWith("AI-2");
    expect(input?.value).toBe("AI-2");
  });
});
