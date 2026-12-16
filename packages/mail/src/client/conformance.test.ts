import path from "node:path";
import { describe, expect, test } from "vitest";
import { conformanceProblems } from "@shepherdjerred/console-ui/testing";

// console-ui's per-app scan; conformance-allowlist.json may only shrink.
test("follows the console-ui vocabulary", async () => {
  expect(
    await conformanceProblems(import.meta.dirname, {
      requirePlatformShell: true,
    }),
  ).toEqual([]);
});

describe("Stylesheet and entrypoint compliance", () => {
  test("main.tsx imports console-ui styles before local styles.css", async () => {
    const mainSource = await Bun.file(
      path.join(import.meta.dirname, "main.tsx"),
    ).text();
    const consoleUiIndex = mainSource.indexOf(
      '"@shepherdjerred/console-ui/styles/index.css"',
    );
    const localStylesIndex = mainSource.indexOf('"./styles.css"');
    expect(consoleUiIndex).toBeGreaterThanOrEqual(0);
    expect(localStylesIndex).toBeGreaterThan(consoleUiIndex);
  });

  test("styles.css uses only --ui-* tokens with zero hex/rgb/hsl color literals and keeps tabpanels unstyled", async () => {
    const rawCss = await Bun.file(
      path.join(import.meta.dirname, "styles.css"),
    ).text();
    const css = rawCss.replaceAll(/\/\*[\s\S]*?\*\//gu, "");

    expect(css.match(/#[0-9a-f]{3,8}\b/giu)).toBeNull();
    expect(css.match(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\s*\(/giu)).toBeNull();
    expect(css).not.toMatch(/\[role=["']?tabpanel["']?\]\s*\{/iu);
  });
});
