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

const oakheart = {
  discordUserId: MEMBER,
  username: "Oakheart",
  role: "custom" as const,
  permissions: held,
};

type FormProps = Parameters<typeof GiveAccessForm>[0];

function form(queryClient: QueryClient, props: Partial<FormProps>) {
  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={storyTrpcClient} queryClient={queryClient}>
        <GiveAccessForm
          guildId={DiscordGuildIdSchema.parse("1337623164146155593")}
          perms={createPermissionSet(permissionsForRole("admin"))}
          members={[oakheart]}
          canRevoke
          pending={false}
          savePending={false}
          onGive={vi.fn()}
          onSave={vi.fn()}
          {...props}
        />
      </TRPCProvider>
    </QueryClientProvider>
  );
}

describe("Give access to someone who already has it", () => {
  test("adds an area and keeps the rest", async () => {
    const onSave = vi.fn<FormProps["onSave"]>();
    const onGive = vi.fn();
    const screen = await render(form(new QueryClient(), { onGive, onSave }));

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

  test("shows their access before saving, if the list arrives late", async () => {
    const onSave = vi.fn<FormProps["onSave"]>();
    const onGive = vi.fn();
    const queryClient = new QueryClient();
    const screen = await render(
      form(queryClient, { members: [], onGive, onSave }),
    );

    await screen.getByLabelText("Person").fill(MEMBER);
    await screen.getByRole("button", { name: "Reports" }).click();
    await screen.rerender(form(queryClient, { onGive, onSave }));
    await screen.getByRole("button", { name: "Save" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Competitions" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(onSave).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Save" }).click();

    await expect.poll(() => onSave.mock.calls.length).toBe(1);
    const [, permissions] = onSave.mock.calls[0] ?? [];
    expect(keys(permissions ?? [])).toEqual(
      expect.arrayContaining(keys([...held, ...areaPermissions("reports")])),
    );
    expect(onGive).not.toHaveBeenCalled();
  });

  test("takes nothing away for a viewer who can't revoke", async () => {
    const screen = await render(form(new QueryClient(), { canRevoke: false }));

    await screen.getByLabelText("Person").fill(MEMBER);
    await expect
      .element(screen.getByRole("button", { name: "Competitions" }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Everything" }))
      .toBeEnabled();
  });
});

describe("Give access after it worked", () => {
  test("leaves the emptied Person field without an error edge", async () => {
    const screen = await render(
      form(new QueryClient(), {
        onGive: (_id, _permissions, done) => {
          done();
        },
      }),
    );
    const person = screen.getByLabelText("Person");

    await person.fill("100000000000000104");
    await screen.getByRole("button", { name: "Reports" }).click();
    await screen.getByRole("button", { name: "Give access" }).click();

    await expect.element(person).toHaveValue("");
    await expect
      .element(screen.getByRole("button", { name: "Give access" }))
      .toBeDisabled();
    expect(person.element().matches(":user-invalid")).toBe(false);
  });
});
