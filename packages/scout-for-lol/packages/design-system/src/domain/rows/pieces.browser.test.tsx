import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { SentenceRow } from "./sentence-row.tsx";
import { StandingsRow } from "./standings-row.tsx";
import { SwitchRow } from "./switch-row.tsx";
import "#styles/index.css";

afterEach(async () => {
  await cleanup();
});

describe("SwitchRow", () => {
  test("toggles from the keyboard and from its words", async () => {
    const onChange = vi.fn();
    const screen = await render(
      <SwitchRow
        label="Save my games"
        detail="Since 4 December"
        checked={false}
        onCheckedChange={onChange}
      />,
    );
    const toggle = screen.getByRole("switch", { name: "Save my games" });
    await expect
      .element(toggle)
      .toHaveAccessibleDescription("Since 4 December");
    await userEvent.tab();
    await userEvent.keyboard(" ");
    await userEvent.click(screen.getByText("Save my games"));
    expect(onChange.mock.calls).toEqual([[true], [true]]);
  });

  test("does nothing while disabled", async () => {
    const onChange = vi.fn();
    const screen = await render(
      <SwitchRow
        label="Save my games"
        checked
        disabled
        onCheckedChange={onChange}
      />,
    );
    await userEvent.click(screen.getByText("Save my games"), { force: true });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("linked rows", () => {
  test("the whole row follows the link and the action stays its own", async () => {
    const onFollow = vi.fn();
    const onAction = vi.fn();
    const screen = await render(
      <div style={{ width: "30rem" }}>
        <SentenceRow
          sentence={<b>RiverQuartz</b>}
          detail="In a game, Thresh"
          href="#river"
          onClick={(event) => {
            event.preventDefault();
            onFollow();
          }}
          trailing={
            <button type="button" onClick={onAction}>
              Watch
            </button>
          }
        />
      </div>,
    );
    // Force: the link's overlay sits above the words, which is the point.
    await userEvent.click(screen.getByText("In a game, Thresh"), {
      force: true,
    });
    expect(onFollow).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Watch" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onFollow).toHaveBeenCalledTimes(1);
  });

  test("a standings row says which one is yours", async () => {
    const screen = await render(
      <StandingsRow place={2} name="Northstar" value="+63" share={0.6} you />,
    );
    await expect.element(screen.getByText("You")).toBeInTheDocument();
  });

  test("a share outside 0 to 1 fails loudly", () => {
    expect(() =>
      StandingsRow({ name: "Northstar", value: "+63", share: 63 }),
    ).toThrow(/share must be 0 to 1/);
  });
});
