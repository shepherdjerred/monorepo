import {
  CompetitionIdSchema,
  DiscordGuildIdSchema,
  P,
} from "@scout-for-lol/data";
import type { AppRouter } from "@scout-for-lol/backend/trpc/router/index.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { CompetitionParticipantsPanel } from "#src/components/competition/competition-participants-panel.tsx";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  createStoryQueryClient,
  type StorySeed,
} from "#src/lib/storybook/trpc-stub.ts";

const GUILD_ID = DiscordGuildIdSchema.parse("100000000000000051");

const seedPermissions: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(trpc.guild.listManageable.queryOptions().queryKey, [
    {
      id: GUILD_ID,
      name: "Rift Study Group",
      icon: null,
      isOwner: true,
      isDiscordAdmin: true,
      customsHistoryAvailable: false,
      hallOfFameEnabled: false,
      permissions: [P("competitions", "invite")],
    },
  ]);
};

/** A server that accepts the invitation. */
const client = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [
    httpBatchLink({
      url: "/trpc",
      fetch: async () => Response.json([{ result: { data: {} } }]),
    }),
  ],
});

afterEach(async () => {
  await cleanup();
});

describe("Inviting to a competition", () => {
  test("leaves the emptied Member field without an error edge", async () => {
    const queryClient = createStoryQueryClient([seedPermissions]);
    const onChanged = vi.fn();
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={client} queryClient={queryClient}>
          <CompetitionParticipantsPanel
            guildId={GUILD_ID}
            competitionId={CompetitionIdSchema.parse(7)}
            status="ACTIVE"
            visibility="INVITE_ONLY"
            maxParticipants={100}
            participants={[]}
            onChanged={onChanged}
          />
        </TRPCProvider>
      </QueryClientProvider>,
    );
    const member = screen.getByLabelText("Member");

    await member.fill("100000000000000104");
    await screen.getByRole("button", { name: "Invite" }).click();

    await expect.poll(() => onChanged.mock.calls.length).toBe(1);
    await expect.element(member).toHaveValue("");
    expect(member.element().matches(":user-invalid")).toBe(false);
  });
});
