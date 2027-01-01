import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { LiveMapEngine } from "#src/engine/livemap-bridge.ts";
import type { LiveMapEngine as LiveMapEngineContract } from "#src/engine/livemap-contract.ts";
import { supportsWebGl2 } from "#src/engine/livemap-readers.ts";
import { MockLiveMapEngine } from "#src/engine/mock-engine.ts";

/** Shows a design on the page's own map, or on the made-up one for `?mock=1`. */
export function mountApp(
  render: (map: {
    readonly engine: LiveMapEngineContract;
    readonly mockPreview: boolean;
    readonly webGlSupported: boolean;
  }) => ReactNode,
): void {
  const container = document.querySelector("#app");
  if (container === null) {
    throw new Error("storm-livemap page is missing #app mount container");
  }
  const mockPreview =
    new URLSearchParams(globalThis.location.search).get("mock") === "1";
  // The map lives as long as the page, so nothing disposes of it.
  const engine = mockPreview ? new MockLiveMapEngine() : new LiveMapEngine();

  createRoot(container).render(
    <StrictMode>
      {render({
        engine,
        mockPreview,
        webGlSupported: mockPreview || supportsWebGl2(),
      })}
    </StrictMode>,
  );
}
