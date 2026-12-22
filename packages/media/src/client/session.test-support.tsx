import { QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { vi } from "vitest";
import { UserSchema } from "#shared/contract.ts";
import { NotificationListSchema } from "#shared/api.ts";
import { queryClient, readApi, readSession } from "./api.ts";
import { routes as clientRoutes } from "./shell/routes.tsx";

export const privateTitle = "Fictional Owner Private Film";
export const privateKey = ["notifications"] as const;
export const owner = UserSchema.parse({
  id: "00000000-0000-4000-8000-000000000002",
  plexAccountId: "synthetic-owner",
  displayName: "Synthetic Owner",
  role: "owner",
  restricted: false,
  version: 1,
});
export const member = UserSchema.parse({
  ...owner,
  id: "00000000-0000-4000-8000-000000000003",
  plexAccountId: "synthetic-member",
  displayName: "Synthetic Member",
  role: "member",
});
export const ownerNotifications = NotificationListSchema.parse([
  {
    id: "00000000-0000-4000-8000-000000000001",
    channel: "in_app",
    state: "accepted",
    version: 1,
    failureReason: null,
    providerStatus: "viewed",
    attempts: 1,
    acceptedAt: "2026-10-17T00:00:00.000Z",
    createdAt: "2026-10-17T00:00:00.000Z",
    event: {
      id: "00000000-0000-4000-8000-000000000005",
      mediaId: "00000000-0000-4000-8000-000000000004",
      kind: "media_available",
      media: {
        id: "00000000-0000-4000-8000-000000000004",
        rootMediaId: "00000000-0000-4000-8000-000000000004",
        rootTitle: privateTitle,
        kind: "movie",
        title: privateTitle,
        artwork: { posterPath: null, backdropPath: null },
      },
    },
  },
]);

export function denied(status = 403) {
  return Response.json(
    { error: { code: "denied", message: "Synthetic access denied" } },
    { status },
  );
}

export function sessionFixture() {
  const routes = new Map<string, () => Response | Promise<Response>>();
  const calls: { url: string; input: RequestInit | undefined }[] = [];
  const stored = new Map<string, string>();
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      stored.set(key, value);
    },
    removeItem: (key: string) => {
      stored.delete(key);
    },
  };
  routes.set("/api/v1/me", () => Response.json(owner));
  routes.set("/api/v1/notifications", () => Response.json(ownerNotifications));
  routes.set("/api/v1/auth/plex/poll/synthetic", () =>
    Response.json({
      status: "authenticated",
      user: member,
      csrfToken: "synthetic-only",
    }),
  );
  routes.set("/api/v1/auth/logout", () => new Response(null, { status: 204 }));
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("document", { cookie: "media-csrf=synthetic-only" });
  vi.stubGlobal("fetch", (url: string, input?: RequestInit) => {
    calls.push({ url, input });
    const response = routes.get(url);
    if (response === undefined)
      throw new Error(`Unregistered synthetic route: ${url}`);
    return Promise.resolve(response());
  });
  return { routes, calls, stored, storage };
}

export const sessionQuery = {
  queryKey: ["me"],
  queryFn: readSession,
  staleTime: 0,
};
export const privateQuery = {
  queryKey: privateKey,
  queryFn: () => readApi("/notifications", NotificationListSchema),
  staleTime: 0,
};

export async function loadOwner() {
  await queryClient.query(sessionQuery);
  await queryClient.query(privateQuery);
}

export async function captureFailure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the retired operation to reject");
}

/**
 * The whole client as the browser mounts it, at a review's address: the
 * production route table in a memory router, so the session gate, the shell,
 * and the page are the ones that ship.
 */
export function renderSession() {
  const router = createMemoryRouter(clientRoutes, {
    initialEntries: ["/notifications"],
  });
  try {
    return renderToString(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  } finally {
    router.dispose();
  }
}
