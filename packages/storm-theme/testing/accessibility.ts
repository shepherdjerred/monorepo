import axe from "axe-core";
import { expect } from "vitest";

/** Fails with each WCAG A or AA rule the document breaks, and where. */
export async function expectAccessible(): Promise<void> {
  const { violations } = await axe.run(document.body, {
    runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
  });
  expect(
    violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html ?? ""}`),
  ).toEqual([]);
}
