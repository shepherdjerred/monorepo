import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import "@shepherdjerred/storm-theme/react.css";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { MockLiveMapEngine } from "#src/engine/mock-engine.ts";
import { NextApp } from "#src/next/app.tsx";
import { applyStormPaletteTokens } from "#src/theme/storm-theme-bridge.ts";
import "#src/styles/map-container.css";
import "#src/styles/tokens.css";
import "#src/styles/livemap-markers.css";
import "#src/next/styles/frame.css";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** The page's own markup: the map, then the interface. */
function mount(node: ReactNode): void {
  const map = document.createElement("div");
  map.id = "map-container";
  const host = document.createElement("div");
  host.id = "app";
  document.body.append(map, host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
}

function box(selector: string): DOMRect {
  const element = document.querySelector(selector);
  if (element === null) {
    throw new Error(`Nothing matches ${selector}`);
  }
  return element.getBoundingClientRect();
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
});

describe("the next design's frame", () => {
  test.each([
    [1440, 900],
    [390, 844],
  ])(
    "gives the map all the room below the header at %dx%d",
    async (width, height) => {
      await page.viewport(width, height);
      mount(<NextApp engine={new MockLiveMapEngine()} />);

      const header = box(".lmHeader");
      const map = box("#map-container");
      expect(header.height).toBeGreaterThan(0);
      expect(map.top).toBe(header.bottom);
      expect(map.bottom).toBe(height);
      expect(map.width).toBe(width);
      expect(document.documentElement.scrollHeight).toBe(height);
    },
  );

  test("lets presses beside the panels reach the map", () => {
    mount(<NextApp engine={new MockLiveMapEngine()} />);
    const map = box("#map-container");
    expect(document.elementFromPoint(map.left + 40, map.top + 40)?.id).toBe(
      "map-container",
    );
  });

  test.each(["light", "dark"] as const)(
    "is accessible in %s, with or without WebGL",
    async (mode) => {
      applyStormPaletteTokens("normal", mode, mode);
      mount(<NextApp engine={new MockLiveMapEngine()} />);
      await expectAccessible();
      act(() => {
        root?.render(
          <NextApp engine={new MockLiveMapEngine()} webGlSupported={false} />,
        );
      });
      await expect
        .element(page.getByText("LiveMap can't run in this browser"))
        .toBeVisible();
      await expectAccessible();
    },
  );
});
