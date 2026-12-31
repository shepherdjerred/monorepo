import { QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, test } from "vitest";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  GUILD_NAVIGATION_ITEMS,
  type GuildNavigationItem,
} from "#src/lib/routes/app-navigation.ts";
import {
  MANAGE_GUILD_ID,
  manageWorld,
} from "#src/lib/storybook/manage-server-seeds.ts";
import {
  createStoryQueryClient,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";
import { GuildOverview } from "./guild-overview.tsx";

/**
 * A server with nothing in it, so no link depends on there being rows, seen by
 * someone who may open exactly one section.
 */
function managePage(item: GuildNavigationItem): string {
  const client = createStoryQueryClient([
    manageWorld({
      names: [],
      isOwner: false,
      permissions: [item.permission, ...(item.additionalPermissions ?? [])],
      features: true,
    }),
  ]);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TRPCProvider trpcClient={storyTrpcClient} queryClient={client}>
        <MemoryRouter initialEntries={[`/g/${MANAGE_GUILD_ID}`]}>
          <Routes>
            <Route path="/g/:guildId" element={<GuildOverview />} />
          </Routes>
        </MemoryRouter>
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

describe("Manage server leads to every section of the menu", () => {
  // This section is the page itself: its panel is the channels.
  const elsewhere = GUILD_NAVIGATION_ITEMS.filter(
    (item) => item.to !== "subscriptions",
  );

  test.each(elsewhere)("$label", (item) => {
    expect(managePage(item)).toContain(
      `href="/g/${MANAGE_GUILD_ID}/${item.to}"`,
    );
  });

  test("Manage server, as the channels on the page itself", () => {
    const subscriptions = GUILD_NAVIGATION_ITEMS.find(
      (item) => item.to === "subscriptions",
    );
    if (subscriptions === undefined) throw new Error("No subscriptions item");
    expect(managePage(subscriptions)).toContain("Channels</h2>");
  });
});
