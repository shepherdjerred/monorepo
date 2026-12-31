import {
  createPermissionSet,
  DiscordGuildIdSchema,
  permissionKey,
  permissionsForRole,
  type Permission,
} from "@scout-for-lol/data";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { GiveAccessForm } from "#src/components/manage-server/access/give-access-form.tsx";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import { areaPermissions, toggleArea } from "#src/lib/server/access-areas.ts";
import { storyTrpcClient } from "#src/lib/storybook/trpc-stub.ts";

const MEMBER = "100000000000000103";
const held = toggleArea([], "competitions");

afterEach(async () => {
  await cleanup();
});

function keys(permissions: readonly Permission[]): string[] {
  return permissions.map((one) => permissionKey(one)).toSorted();
}

describe("Give access to someone who already has it", () => {
  test("adds an area and keeps the rest", async () => {
    const onSave =
      vi.fn<
        (id: string, permissions: Permission[], done: () => void) => void
      >();
    const onGive = vi.fn();
    const queryClient = new QueryClient();
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={storyTrpcClient} queryClient={queryClient}>
          <GiveAccessForm
            guildId={DiscordGuildIdSchema.parse("1337623164146155593")}
            perms={createPermissionSet(permissionsForRole("admin"))}
            members={[
              {
                discordUserId: MEMBER,
                username: "Oakheart",
                role: "custom",
                permissions: held,
              },
            ]}
            canRevoke
            pending={false}
            savePending={false}
            onGive={onGive}
            onSave={onSave}
          />
        </TRPCProvider>
      </QueryClientProvider>,
    );

    await screen.getByLabelText("Person").fill(MEMBER);
    await expect
      .element(screen.getByRole("button", { name: "Competitions" }))
      .toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: "Reports" }).click();
    await screen.getByRole("button", { name: "Save" }).click();

    await expect.poll(() => onSave.mock.calls.length).toBe(1);
    const [id, permissions] = onSave.mock.calls[0] ?? [];
    expect(id).toBe(MEMBER);
    expect(keys(permissions ?? [])).toEqual(
      expect.arrayContaining(keys([...held, ...areaPermissions("reports")])),
    );
    expect(onGive).not.toHaveBeenCalled();
  });
});
