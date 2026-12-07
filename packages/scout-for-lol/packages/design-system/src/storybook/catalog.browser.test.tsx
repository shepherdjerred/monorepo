import { afterEach, describe, expect, test } from "vitest";
import { cleanup } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import { scoutThemes } from "#src/generated/tokens.ts";
import {
  collectComposedStories,
  expectNoBrokenImages,
  expectStoryAccessible,
  mountStory,
  normalizeHex,
} from "#src/storybook/browser.ts";

const storyModules = import.meta.glob("../**/*.stories.tsx", { eager: true });

// Both skins and both modes of the modern skin, plus classic light, without
// multiplying the suite by four. Modern light is the mode the soft surfaces
// are tuned against, so it runs alongside modern dark.
const themes = [
  { skin: "modern", mode: "dark" },
  { skin: "modern", mode: "light" },
  { skin: "classic", mode: "light" },
] as const;

afterEach(async () => {
  await cleanup();
});

for (const theme of themes) {
  const expectedColors = scoutThemes[`${theme.skin}-${theme.mode}`].colors;
  const stories = collectComposedStories(storyModules, preview, theme);

  describe(`design-system catalog [${theme.skin}/${theme.mode}]`, () => {
    for (const story of stories) {
      test(story.id, async () => {
        const mounted = await mountStory(story.Component, theme);
        try {
          await expect
            .poll(() => {
              const styles = getComputedStyle(document.documentElement);
              return {
                canvas: normalizeHex(
                  styles.getPropertyValue("--scout-color-canvas"),
                ),
                surface: normalizeHex(
                  styles.getPropertyValue("--scout-color-surface"),
                ),
                text: normalizeHex(
                  styles.getPropertyValue("--scout-color-text"),
                ),
                textMuted: normalizeHex(
                  styles.getPropertyValue("--scout-color-text-muted"),
                ),
              };
            })
            .toEqual({
              canvas: normalizeHex(expectedColors.canvas),
              surface: normalizeHex(expectedColors.surface),
              text: normalizeHex(expectedColors.text),
              textMuted: normalizeHex(expectedColors.textMuted),
            });

          await expectNoBrokenImages();
          await expectStoryAccessible();
          mounted.verifyNoErrors();
        } finally {
          mounted.dispose();
        }
      });
    }
  });
}
