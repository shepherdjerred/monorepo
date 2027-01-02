import { DiscordGuildIdSchema, P, type Permission } from "@scout-for-lol/data";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, test, vi } from "vitest";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  createStoryQueryClient,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";
import { GuildWorkspace } from "./guild-workspace.tsx";

const guildId = DiscordGuildIdSchema.parse("1084396924348997663");

/** `section` picks a page that shares the heading or draws its own. */
function setup(permissions?: Permission[], section = "players") {
  const client = createStoryQueryClient([]);
  const trpc = createTRPCOptionsProxy({
    client: storyTrpcClient,
    queryClient: client,
  });
  const guilds = trpc.guild.listManageable.queryOptions();
  if (permissions !== undefined) {
    client.setQueryData(guilds.queryKey, [
      {
        id: guildId,
        name: "Private guild",
        icon: null,
        isOwner: false,
        isDiscordAdmin: false,
        customsHistoryAvailable: false,
        hallOfFameEnabled: false,
        permissions,
      },
    ]);
  }
  const child = vi.fn(() => <p>Protected players</p>);
  return {
    child,
    render: () =>
      renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <TRPCProvider trpcClient={storyTrpcClient} queryClient={client}>
            <MemoryRouter initialEntries={[`/g/${guildId}/${section}`]}>
              <Routes>
                <Route path="/g/:guildId" element={<GuildWorkspace />}>
                  <Route path={section} Component={child} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TRPCProvider>
        </QueryClientProvider>,
      ),
    failPermissionRefresh: () =>
      client.query({
        ...guilds,
        staleTime: 0,
        queryFn: () =>
          Promise.reject(new Error("Permission check unavailable")),
      }),
  };
}

test("does not mount the child route while guild access is unresolved", () => {
  const { child, render } = setup();
  expect(render()).not.toContain("Protected players");
  expect(child).not.toHaveBeenCalled();
});

test("mounts the child route when the required section permission is present", () => {
  const { render } = setup([P("players", "read")]);
  expect(render()).toContain("Protected players");
});

test("links to every section the member can read, and no other", () => {
  const html = setup(
    [P("reports", "read"), P("audit", "read")],
    // A section that still shares the heading, and so shows the section links.
    "hall-of-fame",
  ).render();
  expect(
    [...html.matchAll(/href="\/g\/\d+\/([^"]+)"/g)].map((match) => match[1]),
  ).toEqual(["reports", "audit"]);
});

test("withholds the child route when another guild section is readable", () => {
  const { child, render } = setup([P("reports", "read")]);
  expect(render()).toContain("No access to Players");
  expect(child).not.toHaveBeenCalled();
});

test("a failed permissions refresh closes the workspace despite cached access", async () => {
  const { child, failPermissionRefresh, render } = setup([
    P("players", "read"),
  ]);
  await expect(failPermissionRefresh()).rejects.toThrow(
    "Permission check unavailable",
  );
  const html = render();
  expect(html).toContain("Unable to load access");
  expect(html).not.toContain("Private guild");
  expect(child).not.toHaveBeenCalled();
});
