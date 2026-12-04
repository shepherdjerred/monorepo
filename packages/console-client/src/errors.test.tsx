// @vitest-environment jsdom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { TRPCClientError } from "@trpc/client";
import { afterEach, describe, expect, test } from "vitest";
import { mountRouter } from "./testing.tsx";
import { trpcErrorCode, trpcErrorMessage } from "./trpc.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

function failure(message: string, data: unknown): TRPCClientError<never> {
  const error = new TRPCClientError<never>(message);
  Reflect.set(error, "data", data);
  return error;
}

describe("tRPC error helpers", () => {
  test("read the code and prefer the server's Zod issues to its message", () => {
    const refused = failure('[{"code":"too_big"}]', {
      code: "BAD_REQUEST",
      zodError: {
        formErrors: [],
        fieldErrors: { name: ["Too long."], slug: ["Invalid slug."] },
      },
    });
    expect(trpcErrorCode(refused)).toBe("BAD_REQUEST");
    expect(trpcErrorMessage(refused, "Unable to save")).toBe(
      "Too long. Invalid slug.",
    );

    const conflict = failure("Issue revision conflict.", {
      code: "CONFLICT",
      zodError: null,
    });
    expect(trpcErrorCode(conflict)).toBe("CONFLICT");
    expect(trpcErrorMessage(conflict, "Unable to save")).toBe(
      "Issue revision conflict.",
    );
  });

  test("fall back for errors that are not tRPC's", () => {
    expect(trpcErrorCode(new Error("boom"))).toBeUndefined();
    expect(trpcErrorMessage(new Error("boom"), "Unable to save")).toBe("boom");
    expect(trpcErrorMessage("nope", "Unable to save")).toBe("Unable to save");
  });
});

describe("mountRouter", () => {
  const unmounts: (() => void)[] = [];
  afterEach(() => {
    for (const unmount of unmounts.splice(0)) unmount();
  });

  test("renders the matched route inside the wrapper and unmounts cleanly", async () => {
    const rootRoute = createRootRoute();
    const page = createRoute({
      getParentRoute: () => rootRoute,
      path: "/items",
      component: () => <h1>Items</h1>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([page]),
      history: createMemoryHistory({ initialEntries: ["/items"] }),
    });
    const mounted = await mountRouter(router, (app) => (
      <section aria-label="Providers">{app}</section>
    ));
    unmounts.push(mounted.unmount);
    expect(
      mounted.container.querySelector('section[aria-label="Providers"] h1')
        ?.textContent,
    ).toBe("Items");
    expect(document.body.contains(mounted.container)).toBe(true);
  });
});
