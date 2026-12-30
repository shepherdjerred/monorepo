import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConsoleErrorBoundary, ConsoleRouteError } from "./error-boundary.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

function mountElement(node: React.ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  unmounts.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return { container, root };
}

describe("ConsoleErrorBoundary (browser)", () => {
  it("catches a thrown render error, displays the fallback UI, and recovers on Try again", () => {
    let shouldThrow = true;
    const onError = vi.fn();
    const onReload = vi.fn();

    function FlakyView(): React.JSX.Element {
      if (shouldThrow) {
        throw new Error("Exploded during render");
      }
      return <p>Recovered content</p>;
    }

    const { container } = mountElement(
      <ConsoleErrorBoundary onError={onError} onReload={onReload}>
        <FlakyView />
      </ConsoleErrorBoundary>,
    );

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Exploded during render");
    expect(onError).toHaveBeenCalledOnce();

    const reloadButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent.includes("Reload page"),
    );
    expect(reloadButton).not.toBeUndefined();
    act(() => {
      reloadButton?.click();
    });
    expect(onReload).toHaveBeenCalledOnce();

    shouldThrow = false;
    const retryButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent.includes("Try again"),
    );
    expect(retryButton).not.toBeUndefined();
    act(() => {
      retryButton?.click();
    });

    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Recovered content");
  });

  it("wires ConsoleRouteError as TanStack Router defaultErrorComponent and recovers", async () => {
    let shouldThrow = true;

    function ThrowingRoute(): React.JSX.Element {
      if (shouldThrow) {
        throw new Error("Route render crash");
      }
      return <main>Route recovered</main>;
    }

    const rootRoute = createRootRoute();
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: ThrowingRoute,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      defaultErrorComponent: ConsoleRouteError,
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    unmounts.push(() => {
      act(() => {
        root.unmount();
      });
      container.remove();
    });

    await act(async () => {
      await router.load();
      root.render(<RouterProvider router={router} />);
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Route render crash");

    shouldThrow = false;
    const retryButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent.includes("Try again"),
    );
    expect(retryButton).not.toBeUndefined();
    await act(async () => {
      retryButton?.click();
      await router.load();
    });

    expect(container.textContent).toContain("Route recovered");
  });
});
