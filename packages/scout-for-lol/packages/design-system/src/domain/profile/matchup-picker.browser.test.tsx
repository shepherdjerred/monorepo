import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import type { MatchupPickerOption } from "#src/domain/profile/matchup-picker-model.ts";
import { MatchupPicker } from "#src/domain/profile/matchup-picker.tsx";

const OPPONENTS: MatchupPickerOption[] = [
  {
    id: 134,
    name: "Syndra",
    href: "/champions/ahri/middle/vs/syndra/",
    detail: "47.2% · 72 games",
  },
  {
    id: 517,
    name: "Sylas",
    href: "/champions/ahri/middle/vs/sylas/",
    detail: "51.0% · 61 games",
  },
  {
    id: 84,
    name: "Akali",
    href: "/champions/ahri/middle/vs/akali/",
    detail: "58.4% · 89 games",
  },
];

async function openAndHighlightSylas() {
  const onSelect = vi.fn();
  const screen = await render(
    <MatchupPicker
      championName="Ahri"
      opponents={OPPONENTS}
      onSelect={onSelect}
    />,
  );
  const input = screen.getByRole("combobox", { name: "Ahri vs." });
  await userEvent.click(input);
  await userEvent.type(input, "sy");
  await userEvent.keyboard("{ArrowDown}");
  return { screen, onSelect };
}

afterEach(async () => {
  await cleanup();
});

describe("MatchupPicker browser interactions", () => {
  test("preserves the arrow-highlighted opponent when clicking Compare after blur", async () => {
    const { screen, onSelect } = await openAndHighlightSylas();
    await userEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onSelect).toHaveBeenCalledWith(OPPONENTS[1]);
  });

  test("preserves the arrow-highlighted opponent when tabbing to Compare", async () => {
    const { onSelect } = await openAndHighlightSylas();
    await userEvent.keyboard("{Tab}{Enter}");
    expect(onSelect).toHaveBeenCalledWith(OPPONENTS[1]);
  });

  test("clears an explicit highlight on Escape so Compare falls back to the query", async () => {
    const { screen, onSelect } = await openAndHighlightSylas();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onSelect).toHaveBeenCalledWith(OPPONENTS[0]);
  });
});
