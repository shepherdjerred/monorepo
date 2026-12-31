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
function managePage(item: GuildNavigationItem, changes = false): string {
  const client = createStoryQueryClient([
    manageWorld({
      names: [],
      isOwner: false,
      permissions: [item.permission, ...(item.additionalPermissions ?? [])],
      features: true,
      changes,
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
  const history = GUILD_NAVIGATION_ITEMS.find((item) => item.to === "audit");
  if (history === undefined) throw new Error("No audit item");

  test.each(elsewhere)("$label", (item) => {
    // History is reached from the latest changes, once there are some.
    expect(managePage(item, item === history)).toContain(
      `href="/g/${MANAGE_GUILD_ID}/${item.to}"`,
    );
  });

  test("offers no history before anything has changed", () => {
    expect(managePage(history)).toContain("No changes yet.");
    expect(managePage(history)).not.toContain(`/${history.to}"`);
  });

  test("Manage server, as the channels on the page itself", () => {
    const subscriptions = GUILD_NAVIGATION_ITEMS.find(
      (item) => item.to === "subscriptions",
    );
    if (subscriptions === undefined) throw new Error("No subscriptions item");
    expect(managePage(subscriptions)).toContain("Channels</h2>");
  });
});
