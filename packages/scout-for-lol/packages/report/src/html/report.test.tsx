import { getExampleMatch } from "@scout-for-lol/data";
import { Children, isValidElement, type ReactNode } from "react";
import { expect, test } from "vitest";
import { Report } from "#src/html/report.tsx";

/** The words in a tree of elements, without drawing them. */
function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) => {
      if (isValidElement<{ children?: ReactNode }>(child)) {
        return textOf(child.props.children);
      }
      return typeof child === "object" ? "" : child.toString();
    })
    .join("");
}

test.each([
  [1796, "29min 56s"],
  [1800, "30min 0s"],
  [1769, "29min 29s"],
])("shows a game of %i seconds as %s", (durationInSeconds, shown) => {
  const match = getExampleMatch("unranked");
  if (match.queueType === "arena") throw new Error("Not a standard match");

  expect(textOf(Report({ match: { ...match, durationInSeconds } }))).toContain(
    `Defeat${shown}`,
  );
});
