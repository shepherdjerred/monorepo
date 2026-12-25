import "@shepherdjerred/console-ui/styles/index.css";

import { FolderIcon } from "lucide-react";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  CommandPalette,
  CommandPaletteSearch,
  createCommandPaletteStore,
} from "@shepherdjerred/console-ui/components/command-palette.tsx";

const ALL = ["Alerts", "Agents", "Delivery", "Errors"];

test("Enter opens the highlighted option after the list changes, or nothing once it is gone", async () => {
  const store = createCommandPaletteStore(null);
  const chosen = vi.fn<(id: string) => void>();
  let show: (labels: readonly string[]) => void = vi.fn();

  function Palette(): React.JSX.Element {
    const [labels, setLabels] = useState<readonly string[]>(ALL);
    show = setLabels;
    return (
      <CommandPalette store={store} label="Search">
        <CommandPaletteSearch
          store={store}
          label="Search"
          query=""
          onQueryChange={vi.fn()}
          sections={[
            {
              heading: "Consoles",
              items: labels.map((label) => ({
                id: label,
                label,
                icon: FolderIcon,
              })),
            },
          ]}
          keepOpen={() => true}
          onSelect={({ id }) => {
            chosen(id);
          }}
        />
      </CommandPalette>
    );
  }

  const screen = await render(<Palette />);
  store.setOpen(true);
  const selected = (label: string) =>
    expect.element(screen.getByRole("option", { name: label, selected: true }));
  await selected("Alerts").toBeVisible();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  await selected("Delivery").toBeVisible();

  // An option above it leaves: the highlight moves up with its own option.
  show(["Alerts", "Delivery", "Errors"]);
  await expect
    .element(screen.getByRole("option", { name: "Agents" }))
    .not.toBeInTheDocument();
  await selected("Delivery").toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(chosen.mock.calls).toEqual([["Delivery"]]);

  // The highlighted option itself leaves.
  show(["Alerts", "Errors"]);
  await expect
    .element(screen.getByRole("option", { name: "Delivery" }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  expect(chosen).toHaveBeenCalledOnce();
  await userEvent.keyboard("{ArrowUp}{Enter}");
  expect(chosen).toHaveBeenLastCalledWith("Errors");
});
