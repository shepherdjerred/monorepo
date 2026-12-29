import { expect, test } from "@playwright/test";
import { useSeededViewers, type ViewerRoute } from "./viewer-ready.ts";

const openViewer = useSeededViewers();

test.describe("accessibility", () => {
  const routes: readonly (readonly [string, ViewerRoute])[] = [
    ["inbox", "inbox"],
    ["board", "board"],
    ["outline", "outline"],
    ["html", "htmlV2"],
    ["pdf", "pdf"],
    ["video", "mp4"],
    ["markdown", "markdown"],
    ["image", "png"],
    ["cast", "cast"],
    ["file", "bin"],
  ];
  for (const [name, route] of routes) {
    test(`${name} has no axe violations`, async ({ page }) => {
      const { default: AxeBuilder } = await import("@axe-core/playwright");
      await openViewer(page, route);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      expect(
        results.violations.map(
          (v) =>
            `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
        ),
      ).toEqual([]);
    });
  }
});
