import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { describeApprovalError } from "#src/features/approvals/passkey.ts";
import {
  canFillAll,
  describeLongerCover,
  resolvePicks,
} from "#src/features/approvals/task-choice.ts";
import { TaskItems } from "#src/features/approvals/task-items.tsx";
import {
  makeAction,
  makeFill,
  makeTask,
} from "#src/features/approvals/task.test-support.ts";

const card = makeFill({
  kind: "card",
  includeIdentity: true,
  choices: [
    { id: "card-1", title: "Visa", hint: "1111" },
    { id: "card-2", title: "Amex", hint: "2222" },
  ],
  identityChoices: [{ id: "home-1", title: "Home", hint: "" }],
});
const shopping = makeTask({
  title: "Buy cat litter",
  items: [makeFill(), card],
});

function render(task: typeof shopping): string {
  return renderToStaticMarkup(
    createElement(TaskItems, {
      task,
      picks: resolvePicks(task, {}),
      disabled: false,
      compact: true,
      onPick: () => {
        throw new Error("Nothing was picked");
      },
    }),
  );
}

describe("task choices", () => {
  test("a longer approval covers each scope once, and never a card", () => {
    const task = makeTask({
      items: [
        makeAction({ label: "Ban A" }),
        makeAction({ label: "Ban B" }),
        makeAction({ scopeLabel: "TSMC restores", onceOnly: true }),
        makeFill(),
        card,
      ],
    });
    expect(describeLongerCover(task)).toEqual([
      "TSMC moderation",
      "signing in to example.com",
    ]);
  });

  test("fills start with the first match and keep what the person picks", () => {
    expect(resolvePicks(shopping, {})).toEqual({
      "0": { itemId: "login-1", identityItemId: null },
      "1": { itemId: "card-1", identityItemId: "home-1" },
    });
    const pick = { itemId: "card-2", identityItemId: null };
    expect(resolvePicks(shopping, { "1": pick })["1"]).toEqual(pick);
  });

  test("can't be approved while a site has nothing saved for it", () => {
    expect(canFillAll(shopping)).toBe(true);
    const empty = makeFill({ choices: [] });
    expect(canFillAll(makeTask({ items: [card, empty] }))).toBe(false);
  });
});

describe("task items", () => {
  test("shows who, why and the exact command for each action", () => {
    const html = render(
      makeTask({
        items: [
          makeAction({
            reason: "Insulted two players",
            details: { commandText: "toolkit mc ban TestPlayer" },
          }),
        ],
      }),
    );
    expect(html).toContain("Ban TestPlayer");
    expect(html).toContain("Insulted two players");
    expect(html).toContain("toolkit mc ban TestPlayer");
    expect(html).not.toContain("Always asks");
  });

  test("marks what a longer approval leaves out", () => {
    const html = render(shopping);
    expect(html).toContain("Sign in to example.com");
    expect(html).toContain("Use a card on example.com");
    expect(html.match(/Always asks/gu)).toHaveLength(1);
  });
});

describe("describeApprovalError", () => {
  test("says that a closed prompt approved nothing", () => {
    expect(
      describeApprovalError(new DOMException("private", "NotAllowedError")),
    ).toContain("nothing was approved");
    expect(describeApprovalError(new Error("Choose a card"))).toBe(
      "Choose a card",
    );
  });
});
