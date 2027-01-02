import { useState } from "react";
import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "#src/components/overlays/dialog.tsx";
import { MultiSelect, type MultiSelectProps } from "./multi-select.tsx";
import "#styles/index.css";

type Groups = MultiSelectProps["groups"];

const PEOPLE: Groups = [
  {
    label: "Friends",
    options: [
      { value: "river", label: "RiverQuartz" },
      { value: "tidal", label: "TidalWren" },
    ],
  },
  {
    label: "Servers",
    options: [
      { value: "rift", label: "Rift Study Group" },
      { value: "club", label: "Book Club", disabled: true },
    ],
  },
];

const MANY: Groups = [
  {
    options: Array.from({ length: 320 }, (_, index) => ({
      value: String(index),
      label: `channel-${String(index).padStart(3, "0")}`,
    })),
  },
];

function Picker(props: {
  groups?: Groups;
  initial?: string[];
  summary?: (labels: readonly string[]) => string;
}) {
  const [value, setValue] = useState(props.initial ?? []);
  return (
    <>
      <MultiSelect
        label="Who's in"
        placeholder="Pick people"
        {...(props.summary === undefined ? {} : { summary: props.summary })}
        groups={props.groups ?? PEOPLE}
        value={value}
        onValueChange={setValue}
      />
      <span data-testid="value">{value.join(",")}</span>
    </>
  );
}

function query(selector: string): Element {
  const found = document.querySelector(selector);
  if (found === null) throw new Error(`Nothing matches ${selector}`);
  return found;
}

const activeText = (): string =>
  query('[role="option"][data-active="true"]').textContent ?? "";

afterEach(async () => {
  await cleanup();
});

describe("MultiSelect", () => {
  test("keeps the option the keyboard is on in view", async () => {
    const screen = await render(<Picker groups={MANY} />);
    await userEvent.click(screen.getByRole("button", { name: /Who's in/ }));
    const list = query('[role="listbox"]');
    await userEvent.keyboard("{End}");
    expect(activeText()).toBe("channel-319");
    expect(list.scrollTop).toBeGreaterThan(0);
    await userEvent.keyboard("{Home}");
    expect(list.scrollTop).toBe(0);
  });

  test("picks several with the keyboard and returns focus on Escape", async () => {
    const screen = await render(<Picker />);
    const trigger = screen.getByRole("button", { name: /Who's in/ });
    await userEvent.tab();
    await expect.element(trigger).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const search = screen.getByRole("combobox", { name: "Search Who's in" });
    await expect.element(search).toHaveFocus();

    await userEvent.keyboard("{Enter}{ArrowDown}{ArrowDown}{Enter}");
    await expect
      .element(screen.getByTestId("value"))
      .toHaveTextContent("river,rift");
    await expect
      .element(screen.getByRole("option", { name: "RiverQuartz" }))
      .toHaveAttribute("aria-selected", "true");

    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByTestId("value"))
      .toHaveTextContent("river");

    await userEvent.keyboard("{Escape}");
    await expect.element(trigger).toHaveFocus();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  test("searches, announces the count and never picks a disabled option", async () => {
    const screen = await render(<Picker />);
    await userEvent.click(screen.getByRole("button", { name: /Who's in/ }));
    await userEvent.keyboard("book");
    await expect.poll(() => activeText()).toBe("Book Club");
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("1 option");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByTestId("value")).toHaveTextContent("");

    await userEvent.fill(
      screen.getByRole("combobox", { name: "Search Who's in" }),
      "zzz",
    );
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("0 options");
    await expect.element(screen.getByText("No matches")).toBeVisible();
  });

  test("closes on Tab with focus back on the button", async () => {
    const screen = await render(<Picker />);
    const trigger = screen.getByRole("button", { name: /Who's in/ });
    await userEvent.click(trigger);
    await userEvent.keyboard("{Tab}");
    await expect.element(trigger).toHaveFocus();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  test("removes picks by their chips and keeps focus somewhere useful", async () => {
    const screen = await render(
      <Picker initial={["river", "tidal", "rift"]} />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Remove RiverQuartz" }),
    );
    await expect
      .element(screen.getByRole("button", { name: "Remove TidalWren" }))
      .toHaveFocus();
    // One pick is left, so the chips go and the button takes focus.
    await userEvent.keyboard("{Enter}");
    const trigger = screen.getByRole("button", { name: /Who's in/ });
    await expect.element(trigger).toHaveFocus();
    await expect.element(trigger).toHaveTextContent("Rift Study Group");
    expect(document.querySelector(".scout-multi-select__chips")).toBeNull();
  });

  test("shows no chip for the one pick the button already names", async () => {
    await render(<Picker initial={["river"]} />);
    expect(document.querySelector(".scout-multi-select__chips")).toBeNull();
  });

  test("keeps one chip when a custom summary hides the name", async () => {
    const screen = await render(
      <Picker
        initial={["river"]}
        summary={(labels) => `${String(labels.length)} friend`}
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Remove RiverQuartz" }))
      .toBeVisible();
  });

  test("lets a single pick with no option be removed", async () => {
    const screen = await render(<Picker initial={["gone"]} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove gone" }));
    await expect.element(screen.getByTestId("value")).toHaveTextContent("");
    await expect
      .element(screen.getByRole("button", { name: /Who's in/ }))
      .toHaveFocus();
  });

  test("keeps the highlight in view through 320 options", async () => {
    const screen = await render(<Picker groups={MANY} />);
    await userEvent.click(screen.getByRole("button", { name: /Who's in/ }));
    await userEvent.keyboard("{End}");
    await expect.poll(() => activeText()).toBe("channel-319");
    const list = query('[role="listbox"]');
    await expect.poll(() => list.scrollTop).toBeGreaterThan(0);
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByTestId("value")).toHaveTextContent("319");
  });

  test("works inside a dialog: scrolls, picks, and Escape closes only itself", async () => {
    const screen = await render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Add a player</DialogTitle>
          <Picker groups={MANY} />
        </DialogContent>
      </Dialog>,
    );
    await userEvent.click(screen.getByRole("button", { name: /Who's in/ }));
    const list = query('[role="listbox"]');
    await userEvent.wheel(screen.getByRole("listbox"), {
      delta: { y: 600 },
    });
    await expect.poll(() => list.scrollTop).toBeGreaterThan(0);

    await userEvent.click(
      screen.getByRole("option", { name: "channel-020", exact: true }),
    );
    await expect.element(screen.getByTestId("value")).toHaveTextContent("20");

    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("dialog", { name: "Add a player" }))
      .toBeVisible();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });
});

describe("MultiSelect in a narrow column", () => {
  test("cuts a long pick off inside the control", async () => {
    const long = "a-channel-with-a-name-that-goes-on-and-on-past-the-edge";
    await render(
      <div style={{ width: "20rem" }}>
        <Picker
          groups={[{ options: [{ value: "long", label: long }] }]}
          initial={["long"]}
        />
      </div>,
    );
    const column = query(".scout-multi-select").parentElement;
    const trigger = query(".scout-multi-select__trigger");
    expect(trigger.getBoundingClientRect().right).toBeLessThanOrEqual(
      column?.getBoundingClientRect().right ?? 0,
    );
  });
});
