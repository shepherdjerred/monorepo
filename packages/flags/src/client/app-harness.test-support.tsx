import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { vi } from "vitest";
import { createThemeStore, type ThemeStore } from "@shepherdjerred/console-ui";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { createFlagsData } from "@shepherdjerred/flags/client/api.ts";
import { createFlagsAppRouter } from "@shepherdjerred/flags/client/app.tsx";
import { SEARCH_URL_DELAY_MS } from "@shepherdjerred/flags/client/router.tsx";
import { TRPCProvider } from "@shepherdjerred/flags/client/trpc.ts";

const noop = (): void => {
  // Static media queries never fire events here.
};

/** Lets fetches resolve and React Query and React commit what they bring. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 4; round += 1)
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  // React Query loads the editor and diff through dynamic imports. Keep those
  // imports in the test's act boundary so teardown cannot unregister their mocks.
  await act(async () => {
    await vi.dynamicImportSettled();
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

export type MountedApp = {
  readonly container: HTMLDivElement;
  readonly root: Root;
  /** Where the router is: path, search and hash, as the address bar shows it. */
  readonly location: () => string;
  /** Navigates in the page, as a link or the palette does. */
  readonly navigate: (href: string) => Promise<void>;
};

/**
 * Mounts the whole app at `entry` in a fresh container, on a memory history,
 * with the page's own query and tRPC clients, and waits for it to settle.
 */
export async function mountApp(
  entry: string,
  theme: ThemeStore,
): Promise<MountedApp> {
  stubNarrowViewport();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const router = createFlagsAppRouter(
    theme,
    createMemoryHistory({ initialEntries: [entry] }),
  );
  const { queryClient, trpcClient } = createFlagsData();
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
          <RouterProvider router={router} />
        </TRPCProvider>
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
  // Initial requests can mount further queries, and LoadingBlock can keep
  // the fallback visible briefly after a request finishes. Wait here only:
  // navigation tests deliberately hold later responses while inspecting UI.
  await vi.waitUntil(
    async () => {
      await settle();
      return (
        router.state.status === "idle" &&
        queryClient.isFetching() === 0 &&
        container.querySelector("main") !== null &&
        container.querySelector('.ui-state[data-kind="loading"]') === null
      );
    },
    { timeout: 3000, message: "Initial Flags view is still loading" },
  );
  return {
    container,
    root,
    location: () => {
      const { pathname, searchStr, hash } = router.state.location;
      return `${pathname}${searchStr}${hash.length === 0 ? "" : `#${hash}`}`;
    },
    navigate: async (href) => {
      await act(async () => {
        await router.navigate({ href });
      });
      await settle();
    },
  };
}

/** Waits until a search field has written what was typed to the URL. */
export async function searchWritten(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, SEARCH_URL_DELAY_MS);
    });
  });
  await settle();
}

/** `deployments.list` for a test's fixture documents. */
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
): { id: string; revision: number; flagCount: number }[] {
  return Object.values(documents).map((stored) => ({
    id: stored.id,
    revision: stored.revision,
    flagCount: stored.flags.length,
  }));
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

/**
 * Opens a Base UI select the way a press does, so its list mounts. jsdom's
 * pointer events carry no `pointerType`, so Base UI opens on the click at
 * once; a `mousedown` would also queue an open for the next animation frame,
 * which could re-open the list after a pick, so none is sent.
 */
export async function openPicker(trigger: HTMLElement): Promise<void> {
  await act(async () => {
    for (const type of ["pointerdown", "pointerup", "mouseup"])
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

/** Opens the picker (if not already open) and picks the option with exactly this text. */
export async function choosePicker(
  trigger: HTMLElement,
  text: string,
): Promise<void> {
  if (trigger.getAttribute("aria-expanded") !== "true") {
    await openPicker(trigger);
  }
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
