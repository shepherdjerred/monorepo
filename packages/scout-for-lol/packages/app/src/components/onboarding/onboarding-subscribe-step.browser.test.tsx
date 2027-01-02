import {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpLink, routerType } from "@trpc/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import type { AppRouter } from "@scout-for-lol/backend/trpc/router/index.ts";
import { OnboardingSubscribeStep } from "#src/components/onboarding/onboarding-subscribe-step.tsx";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import "#src/styles/global.css";

const GUILD_ID = DiscordGuildIdSchema.parse("1337623164146155593");
const CHANNEL = DiscordChannelIdSchema.parse("1102938475610293847");

/** Every add works; every other read stays pending. */
const trpcClient = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [
    httpLink({
      url: "/trpc",
      fetch: async (input) =>
        String(input instanceof Request ? input.url : input).includes(
          "subscription.add",
        )
          ? Response.json({ result: { data: { kind: "created" } } })
          : new Promise<Response>(() => {
              // Intentionally never resolved.
            }),
    }),
  ],
});

afterEach(async () => {
  await cleanup();
});

describe("Add players after one was added", () => {
  test("leaves the emptied fields without an error edge", async () => {
    const onAdded = vi.fn();
    const queryClient = new QueryClient();
    const router = createMemoryRouter([
      {
        path: "*",
        element: (
          <OnboardingSubscribeStep
            mode="more"
            guildId={GUILD_ID}
            channels={[{ id: CHANNEL, name: "match-reports" }]}
            username=""
            discordId=""
            existingSubs={[]}
            self={null}
            onAdded={onAdded}
            onContinue={vi.fn()}
            onBack={vi.fn()}
            onSkip={vi.fn()}
          />
        ),
      },
    ]);
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          <RouterProvider router={router} />
        </TRPCProvider>
      </QueryClientProvider>,
    );
    const riotId = screen.getByLabelText(/^Riot ID/);
    const name = screen.getByLabelText("Name in Scout");

    await riotId.fill("RiverQuartz#NA1");
    await name.fill("RiverQuartz");
    await screen.getByRole("button", { name: "Add player" }).click();

    await expect.poll(() => onAdded.mock.calls.length).toBe(1);
    await expect.element(name).toHaveValue("");
    await expect.element(riotId).toHaveValue("");
    expect(riotId.element().matches(":user-invalid")).toBe(false);
    expect(name.element().matches(":user-invalid")).toBe(false);
  });
});
