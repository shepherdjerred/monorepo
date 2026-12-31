import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { AppNavigation } from "#src/components/chrome/app-navigation.tsx";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  createStoryQueryClient,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";

const LONG_NAME = "The Extremely Long Server Name ".repeat(3).trim();

function guild(index: number, name = `Server ${index.toString()}`) {
  return {
    id: DiscordGuildIdSchema.parse(`11022222222222222${index.toString()}`),
    name,
    icon: null,
  };
}

type Profiles = "available" | "solo" | "outage" | "no_shared_guild" | "pending";

function profileStatus(profiles: Exclude<Profiles, "pending">) {
  if (profiles === "no_shared_guild") return { state: profiles } as const;
  return {
    state: "available",
    servers: profiles === "outage" ? "unavailable" : "available",
    guildCount: profiles === "available" ? 1 : 0,
  } as const;
}

function setup(profiles: Profiles) {
  const client = createStoryQueryClient([]);
  // A failed query stays failed, rather than asking again as it renders.
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryOnMount: false },
  });
  const trpc = createTRPCOptionsProxy({
    client: storyTrpcClient,
    queryClient: client,
  });
  const list = trpc.consumerGuild.list.queryOptions();
  const manageable = trpc.guild.listManageable.queryOptions();
  if (profiles !== "pending") {
    client.setQueryData(
      trpc.consumerPlayer.status.queryOptions(undefined).queryKey,
      profileStatus(profiles),
    );
    client.setQueryData(manageable.queryKey, []);
  }
  return {
    servers: (guilds: ReturnType<typeof guild>[]) => {
      client.setQueryData(list.queryKey, guilds);
    },
    failServers: async () => {
      await expect(
        client.query({
          ...list,
          queryFn: () => Promise.reject(new Error("Discord is down")),
        }),
      ).rejects.toThrow("Discord is down");
    },
    noDiscord: async () => {
      client.removeQueries({ queryKey: manageable.queryKey });
      const refusal = Object.assign(new Error("Link Discord first"), {
        data: { discordLinkRequired: true, httpStatus: 403 },
      });
      await expect(
        client.query({
          ...manageable,
          queryFn: () => Promise.reject(refusal),
        }),
      ).rejects.toThrow("Link Discord first");
    },
    render: (path = "/") =>
      renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <TRPCProvider trpcClient={storyTrpcClient} queryClient={client}>
            <MemoryRouter initialEntries={[path]}>
              <AppNavigation />
            </MemoryRouter>
          </TRPCProvider>
        </QueryClientProvider>,
      ),
  };
}

function links(html: string): string[] {
  return [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map(
    (match) => match[1] ?? "",
  );
}

describe("the server list", () => {
  test("still loading, the rest of the menu is there", () => {
    const html = setup("pending").render();
    expect(html).toContain("Loading servers");
    expect(links(html)).toEqual(["/", "/competitions", "/reports", "/manage"]);
  });

  test("failed, it says so with a retry and the rest of the menu stays", async () => {
    const menu = setup("available");
    await menu.failServers();
    const html = menu.render();
    expect(html).toContain("Servers didn&#x27;t load");
    expect(html).toContain("Retry");
    expect(links(html)).toEqual([
      "/",
      "/players",
      "/competitions",
      "/reports",
      "/champions",
      "/manage",
    ]);
  });

  test("with no servers, only the way to add one", () => {
    const html = setup("no_shared_guild").render();
    expect(html).not.toContain("Loading servers");
    expect(html).not.toContain("didn&#x27;t load");
    expect(html).not.toContain("League");
    expect(links(html)).toEqual(["/", "/competitions", "/reports", "/manage"]);
  });

  const SOLO_LINKS = ["/", "/players", "/champions", "/manage"];

  test("sharing none but let in, only what works without a server", () => {
    const menu = setup("solo");
    menu.servers([]);
    expect(links(menu.render())).toEqual(SOLO_LINKS);
  });

  test("with no Discord, the same menu and no failed server list", async () => {
    const menu = setup("solo");
    menu.servers([]);
    await menu.noDiscord();
    const html = menu.render();
    expect(html).not.toContain("didn&#x27;t load");
    expect(links(html)).toEqual(SOLO_LINKS);
  });

  test("while Discord cannot say, nothing is hidden", async () => {
    const menu = setup("outage");
    await menu.failServers();
    const html = menu.render();
    expect(html).toContain("Servers didn&#x27;t load");
    expect(links(html)).toContain("/competitions");
    expect(links(html)).toContain("/reports");
  });

  test("with thirty, opens on eight and always keeps the open one", () => {
    const menu = setup("available");
    menu.servers(Array.from({ length: 30 }, (_, index) => guild(index + 10)));
    expect(menu.render()).toContain("Show all 30");
    const last = guild(39);
    const html = menu.render(`/servers/${last.id}`);
    expect(
      links(html).filter((href) => href.startsWith("/servers/")),
    ).toHaveLength(9);
    expect(html).toMatch(
      new RegExp(`aria-current="page"[^>]*href="/servers/${last.id}"`),
    );
  });

  test("a long name is in the menu whole", () => {
    const menu = setup("available");
    menu.servers([guild(10, LONG_NAME)]);
    expect(menu.render()).toContain(LONG_NAME);
  });
});

test("marks one entry as the current page", () => {
  const menu = setup("available");
  menu.servers([guild(10)]);
  const html = menu.render("/players/42");
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toMatch(/aria-current="page"[^>]*href="\/players"/);
});

test("the groups are named lists, not landmarks that clash with a page's own", () => {
  const html = setup("available").render();
  expect(html).not.toContain("<section");
  expect(html.match(/<ul [^>]*aria-labelledby=/g)).toHaveLength(3);
});
