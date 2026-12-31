import axe from "axe-core";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import { collectComposedStories, mountStory } from "./browser.ts";

/**
 * The shared pieces again, against what the catalog run leaves out: the 24px
 * target-size rule and the fourth theme. The open multi-select is checked too.
 */
const modules = import.meta.glob(
  [
    "../domain/page/*.stories.tsx",
    "../domain/ask/*.stories.tsx",
    "../domain/rows/face-stack.stories.tsx",
    "../domain/rows/{sentence,switch,standings}-row.stories.tsx",
    "../domain/profile/{hero-panel,page-states,progress-bar}.stories.tsx",
    "../domain/form-dialog.stories.tsx",
    "../components/forms/{field,radio-cards,multi-select}.stories.tsx",
  ],
  { eager: true },
);

const themes = [
  { skin: "modern", mode: "dark" },
  { skin: "modern", mode: "light" },
  { skin: "classic", mode: "dark" },
  { skin: "classic", mode: "light" },
] as const;

async function violations(): Promise<string[]> {
  await Promise.allSettled(
    document
      .getAnimations()
      .filter(
        (animation) =>
          animation.effect?.getComputedTiming().iterations !== Infinity,
      )
      .map((animation) => animation.finished),
  );
  const results = await axe.run(document.body, {
    rules: {
      "target-size": { enabled: true },
      region: { enabled: false },
      "landmark-one-main": { enabled: false },
      "page-has-heading-one": { enabled: false },
      bypass: { enabled: false },
      "heading-order": { enabled: false },
    },
  });
  return results.violations.flatMap((violation) =>
    violation.nodes.map(
      (node) => `${violation.id}: ${node.html} ${node.failureSummary ?? ""}`,
    ),
  );
}

afterEach(async () => {
  await cleanup();
});

for (const theme of themes) {
  describe(`shared pieces [${theme.skin}/${theme.mode}]`, () => {
    test.each(collectComposedStories(modules, preview, theme))(
      "$id",
      async (story) => {
        const mounted = await mountStory(story.Component, theme);
        try {
          expect(await violations()).toEqual([]);
          const trigger = document.querySelector<HTMLButtonElement>(
            ".scout-multi-select__trigger:not(:disabled)",
          );
          if (story.id.startsWith("Components/Forms/MultiSelect/")) {
            trigger?.click();
            if (trigger !== null) {
              await expect
                .poll(() => document.querySelector('[role="listbox"]'))
                .not.toBeNull();
              expect(await violations()).toEqual([]);
            }
          }
          mounted.verifyNoErrors();
        } finally {
          mounted.dispose();
        }
      },
    );
  });
}
