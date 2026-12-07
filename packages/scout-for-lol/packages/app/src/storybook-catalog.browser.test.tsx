import { afterEach, describe, test } from "vitest";
import { cleanup } from "vitest-browser-react";
import {
  collectComposedStories,
  expectStoryAccessible,
  mountStory,
} from "@scout-for-lol/design-system/storybook/browser";
import preview from "#storybook/preview.tsx";

const storyModules = import.meta.glob("./**/*.stories.tsx", { eager: true });

// One theme, deliberately. The design-system suite already sweeps both skins
// and both modes over the primitives these screens are built from, so what is
// left to check here is composition and data state — neither of which varies
// by theme. A second combination would double the lane for no new signal.
const theme = { skin: "modern", mode: "dark" } as const;
const stories = collectComposedStories(storyModules, preview, theme);

afterEach(async () => {
  await cleanup();
});

describe("app catalog [modern/dark]", () => {
  for (const story of stories) {
    test(story.id, async () => {
      const mounted = await mountStory(story.Component, theme);
      try {
        await expectStoryAccessible();
        mounted.verifyNoErrors();
      } finally {
        mounted.dispose();
      }
    });
  }
});
