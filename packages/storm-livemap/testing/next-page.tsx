// The page that index.html and src/next/main.tsx build, for browser tests.
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { mountAppHeader } from "@shepherdjerred/storm-theme/chrome";
import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/react.css";
import { MockLiveMapEngine } from "#src/engine/mock-engine.ts";
import { readMockPlayersIn } from "#src/engine/mock-fixtures.ts";
import { NextApp } from "#src/next/app.tsx";
import "#src/styles/map-container.css";
import "#src/styles/tokens.css";
import "#src/styles/livemap-markers.css";
import "#src/next/styles/find.css";
import "#src/next/styles/frame.css";
import "#src/next/styles/panels.css";
import "#src/next/styles/phone.css";
import "#src/next/styles/search.css";

let root: Root | undefined;

/** The page's own markup: the map, then the theme root with the interface. */
export function mount({
  engine = new MockLiveMapEngine(),
  readPlayers = readMockPlayersIn,
  webGlSupported = true,
} = {}): void {
  document.documentElement.dataset["stormSurface"] = "livemap";
  const map = document.createElement("div");
  map.id = "map-container";
  const themeRoot = document.createElement("div");
  themeRoot.id = "storm-theme-root";
  const account = document.createElement("div");
  account.dataset["stormAccount"] = "";
  const host = document.createElement("div");
  host.id = "app";
  themeRoot.append(account, host);
  document.body.append(map, themeRoot);
  const searchSlot = mountAppHeader(themeRoot, new Date());
  root = createRoot(host);
  flushSync(() => {
    root?.render(
      <NextApp
        engine={engine}
        searchSlot={searchSlot}
        webGlSupported={webGlSupported}
        readPlayers={readPlayers}
      />,
    );
  });
}

/** Shows something else in the page's place for the interface. */
export function renderInstead(content: React.ReactNode): void {
  flushSync(() => {
    root?.render(content);
  });
}

export function unmount(): void {
  root?.unmount();
  root = undefined;
  document.body.replaceChildren();
}

/** A colour halfway through its transition is not one to measure. */
export function stopTransitions(): void {
  const still = document.createElement("style");
  still.textContent = "* { transition: none !important; }";
  document.body.append(still);
}

export function box(selector: string): DOMRect {
  const element = document.querySelector(selector);
  if (element === null) {
    throw new Error(`Nothing matches ${selector}`);
  }
  return element.getBoundingClientRect();
}
