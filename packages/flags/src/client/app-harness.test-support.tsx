import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";
import { createThemeStore, type ThemeStore } from "@shepherdjerred/console-ui";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { createQueryClient } from "@shepherdjerred/flags/client/api.ts";
import { App } from "@shepherdjerred/flags/client/app.tsx";

const noop = (): void => {
  // Static media queries never fire events here.
};

/** Lets fetches resolve and React Query and React commit what they bring. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 4; round += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

/** jsdom has no `matchMedia`; the top bar asks whether the sidebar shows. */
export function stubNarrowViewport(): void {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    addEventListener: noop,
    removeEventListener: noop,
  }));
}

/**
 * Mounts the whole app at `entry` in a fresh container, beside `probe` (which
 * lets a test read the router's location), and waits for it to settle.
 */
export async function mountApp(
  entry: string,
  theme: ThemeStore,
  probe: ReactNode,
): Promise<{ readonly container: HTMLDivElement; readonly root: Root }> {
  stubNarrowViewport();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[entry]} useTransitions={false}>
          <App theme={theme} />
          {probe}
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
  await settle();
  return { container, root };
}

/** `GET /v1/deployments` for a test's fixture documents. */
export function deploymentList(
  documents: Readonly<
    Record<
      string,
      {
        readonly id: string;
        readonly revision: number;
        readonly flags: readonly FlagValue[];
      }
    >
  >,
): Response {
  return Response.json({
    deployments: Object.values(documents).map((stored) => ({
      id: stored.id,
      revision: stored.revision,
      flagCount: stored.flags.length,
    })),
  });
}

/** For `afterEach`: unmounts the test's apps, unstubs globals, clears the page. */
export function unmountAll(roots: Root[]): void {
  for (const root of roots.splice(0))
    act(() => {
      root.unmount();
    });
  vi.unstubAllGlobals();
  document.body.replaceChildren();
}

/** A light theme store whose storage and media query never change. */
export function testTheme(): ThemeStore {
  return createThemeStore("ops-theme", {
    storage: () => ({
      getItem: () => null,
      setItem: noop,
      removeItem: noop,
    }),
    darkQuery: { matches: false, addEventListener: noop },
    root: { dataset: {} },
    onStorage: noop,
  });
}

/** A primary-button click, as a user makes it, then a settle. */
export async function press(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
    await Promise.resolve();
  });
  await settle();
}

/** Replaces an input's text the way typing does, so React sees the change. */
export async function typeText(input: Element, text: string): Promise<void> {
  if (!(input instanceof HTMLInputElement))
    throw new TypeError("typeText needs an <input>");
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", text, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
}

/** The element with this id anywhere in the document, or null. */
export function byId(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
}

/** Opens a Base UI select the way a press does, so its list mounts. */
export async function openPicker(trigger: HTMLElement): Promise<void> {
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
      trigger.dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }),
      );
    trigger.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
    await Promise.resolve();
  });
  await settle();
}

/** The open picker's options, in order. */
export function pickerOptions(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}

/** Opens the picker and picks the option with exactly this text. */
export async function choosePicker(
  trigger: HTMLElement,
  text: string,
): Promise<void> {
  await openPicker(trigger);
  const target = pickerOptions().find((option) => option.textContent === text);
  if (target === undefined) throw new Error(`no option "${text}"`);
  await act(async () => {
    // Base UI commits a click that began with a pointer press on the item.
    target.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
    target.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
    await Promise.resolve();
  });
  await settle();
}
