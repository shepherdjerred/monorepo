import axe from "axe-core";
import { composeStories, type Preview } from "@storybook/react-vite";
import { createElement, type ComponentType } from "react";
import { expect } from "vitest";
import { render, type RenderResult } from "vitest-browser-react";
import { z } from "zod";
import {
  writeScoutThemePreference,
  type ScoutModePreference,
  type ScoutSkin,
} from "#src/runtime/theme.ts";

/**
 * Axe rules that judge the document a fragment was lifted out of.
 *
 * A story renders one component, so these fail on every story for reasons no
 * component owns — including heading-order, which a panel starting at `<h3>`
 * cannot satisfy without the page that precedes it.
 */
export const STORY_PAGE_LEVEL_AXE_RULES = [
  "region",
  "landmark-one-main",
  "page-has-heading-one",
  "bypass",
  "heading-order",
] as const;

export type StoryTheme = {
  readonly skin: ScoutSkin;
  readonly mode: ScoutModePreference;
};

export type ComposedStoryEntry = {
  readonly id: string;
  readonly Component: ComponentType;
};

const StoryMetaSchema = z.object({
  title: z.string().optional(),
});

const StoryModuleRecordSchema = z.looseObject({
  default: z.unknown(),
});

const StoryModuleSchema = z.custom<Parameters<typeof composeStories>[0]>(
  (value) => StoryModuleRecordSchema.safeParse(value).success,
);

const StoryComponentSchema = z.custom<ComponentType>(
  (value) => typeof value === "function",
);

/**
 * Flattens all Storybook modules loaded via `import.meta.glob` into composed
 * React components with the package's preview annotations and requested theme
 * globals applied.
 */
export function collectComposedStories(
  modules: Readonly<Record<string, unknown>>,
  preview: Preview,
  theme: StoryTheme,
): ComposedStoryEntry[] {
  const annotations: Preview = {
    ...preview,
    initialGlobals: {
      ...preview.initialGlobals,
      skin: theme.skin,
      mode: theme.mode,
    },
  };
  const entries: ComposedStoryEntry[] = [];
  for (const [modulePath, mod] of Object.entries(modules).toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const parsedModule = StoryModuleSchema.safeParse(mod);
    if (!parsedModule.success) {
      continue;
    }
    const parsedMeta = StoryMetaSchema.safeParse(parsedModule.data.default);
    const title =
      parsedMeta.success && parsedMeta.data.title !== undefined
        ? parsedMeta.data.title
        : modulePath;
    const composed = composeStories(parsedModule.data, annotations);
    for (const [exportName, storyValue] of Object.entries(composed)) {
      const parsedComponent = StoryComponentSchema.safeParse(storyValue);
      if (!parsedComponent.success) {
        continue;
      }
      entries.push({
        id: `${title}/${exportName}`,
        Component: parsedComponent.data,
      });
    }
  }
  return entries;
}

/**
 * Mounts one composed story in Vitest Browser Mode, asserts the requested theme
 * applied and something rendered, and collects runtime errors (`error`,
 * `unhandledrejection`, and `console.error`) until `verifyNoErrors` is called.
 */
export async function mountStory(
  component: ComponentType,
  theme: StoryTheme,
): Promise<{
  readonly screen: RenderResult;
  readonly verifyNoErrors: () => void;
  readonly dispose: () => void;
}> {
  const errors: string[] = [];
  const onError = (event: ErrorEvent): void => {
    errors.push(`pageerror: ${event.message}`);
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    errors.push(`unhandledrejection: ${String(event.reason)}`);
  };
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]): void => {
    errors.push(`console.error: ${args.map(String).join(" ")}`);
    originalConsoleError(...args);
  };

  globalThis.addEventListener("error", onError);
  globalThis.addEventListener("unhandledrejection", onRejection);

  writeScoutThemePreference(globalThis.localStorage, {
    version: 1,
    skin: theme.skin,
    mode: theme.mode,
  });

  const screen = await render(createElement(component));

  await expect
    .poll(() => document.documentElement.dataset["scoutSkin"])
    .toBe(theme.skin);
  if (theme.mode !== "system") {
    await expect
      .poll(() => document.documentElement.dataset["scoutMode"])
      .toBe(theme.mode);
  }
  expect(screen.container.children.length).toBeGreaterThan(0);

  const dispose = (): void => {
    globalThis.removeEventListener("error", onError);
    globalThis.removeEventListener("unhandledrejection", onRejection);
    console.error = originalConsoleError;
  };

  return {
    screen,
    verifyNoErrors: () => {
      expect(errors).toEqual([]);
    },
    dispose,
  };
}

/**
 * Waits for every `<img>` in the document to finish loading and asserts none
 * failed (`naturalWidth === 0`).
 */
export async function expectNoBrokenImages(): Promise<void> {
  const images = [...document.querySelectorAll("img")];
  for (const image of images) {
    image.loading = "eager";
  }
  await Promise.all(
    images.map(async (image) => {
      if (image.complete) return;
      await new Promise<void>((resolve) => {
        const settle = (): void => {
          resolve();
        };
        image.addEventListener("load", settle, { once: true });
        image.addEventListener("error", settle, { once: true });
        globalThis.setTimeout(settle, 5000);
      });
    }),
  );
  const broken = images
    .filter((image) => image.naturalWidth === 0)
    .map((image) => (image.currentSrc === "" ? image.src : image.currentSrc));
  expect(broken).toEqual([]);
}

function formatAxeViolations(violations: readonly axe.Result[]): string {
  return violations
    .map((violation) => {
      const nodes = violation.nodes
        .map((node) => `  - ${node.target.join(" ")}: ${node.html}`)
        .join("\n");
      return `${violation.id} (${violation.impact ?? "unknown"}): ${violation.help}\n${nodes}`;
    })
    .join("\n");
}

/** Runs axe-core over the mounted story, ignoring page-level rules a fragment cannot satisfy. */
export async function expectStoryAccessible(
  context: Element = document.body,
): Promise<void> {
  // Let finite entrance transitions (e.g. tooltip fade-ins) settle so axe
  // measures final rendered colors rather than mid-transition opacity.
  const finiteAnimations = document
    .getAnimations()
    .filter(
      (animation) =>
        animation.effect?.getComputedTiming().iterations !== Infinity,
    );
  await Promise.allSettled(
    finiteAnimations.map((animation) => animation.finished),
  );
  const disabledRules = Object.fromEntries(
    STORY_PAGE_LEVEL_AXE_RULES.map((rule) => [rule, { enabled: false }]),
  );
  const results = await axe.run(context, { rules: disabledRules });
  expect(results.violations, formatAxeViolations(results.violations)).toEqual(
    [],
  );
}

/**
 * Waits for a bottom sheet dialog's slide-up transition to settle at the bottom
 * of the viewport and verifies its full-width phone geometry.
 */
export async function expectBottomSheetGeometry(
  sheetElement: () => Element,
  expectedWidth: number,
  expectedBottom: number,
): Promise<void> {
  await expect
    .poll(() => {
      const box = sheetElement().getBoundingClientRect();
      return Math.round(box.y + box.height);
    })
    .toBe(expectedBottom);
  expect(sheetElement().getBoundingClientRect().width).toBe(expectedWidth);
}

/**
 * Normalizes 3-digit hex values like `#fff` to 6-digit `#ffffff` for token
 * comparisons against computed custom properties.
 */
export function normalizeHex(value: string): string {
  const hex = value.trim().toLowerCase();
  return hex.replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/, "#$1$1$2$2$3$3");
}
