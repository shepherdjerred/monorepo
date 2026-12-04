import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach } from "vitest";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/**
 * Renders into a fresh host for jsdom component tests and unmounts it,
 * with anything portalled into the body, after each test. Call once at a
 * test file's top level.
 */
export function createDomMount(): (node: ReactNode) => HTMLElement {
  let root: Root | undefined;
  let host: HTMLElement | undefined;
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    document.body.replaceChildren();
  });
  return (node) => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(node);
    });
    return host;
  };
}
