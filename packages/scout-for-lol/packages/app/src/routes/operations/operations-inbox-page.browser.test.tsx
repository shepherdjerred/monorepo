import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  createStoryQueryClient,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";
import "#src/styles/global.css";
import { OperationsInboxPage } from "./operations-inbox-page.tsx";

function InboxFixture({ available }: { available: boolean }) {
  const client = createStoryQueryClient([
    (trpc, queryClient) => {
      queryClient.setQueryData(
        trpc.operations.inbox.availability.queryKey(),
        available
          ? { available, unreadCount: 0 }
          : {
              available,
              unreadCount: 0,
              supportUrl: "https://support.example.com/",
            },
      );
    },
  ]);
  return (
    <QueryClientProvider client={client}>
      <TRPCProvider trpcClient={storyTrpcClient} queryClient={client}>
        <MemoryRouter initialEntries={["/operations/inbox"]}>
          <OperationsInboxPage />
        </MemoryRouter>
      </TRPCProvider>
    </QueryClientProvider>
  );
}

afterEach(async () => {
  await cleanup();
});

test.each([
  { label: "desktop", width: 1280, height: 720 },
  { label: "mobile", width: 390, height: 844 },
])(
  "hosted inbox bookmarks open Support on $label",
  async ({ width, height }) => {
    await page.viewport(width, height);
    const screen = await render(<InboxFixture available={false} />);
    await expect
      .element(
        screen.getByRole("heading", { name: "Scout cases are in Support" }),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Open Support" }))
      .toHaveAttribute("href", "https://support.example.com/");
    await expect
      .element(screen.getByRole("button", { name: "Refresh" }))
      .not.toBeInTheDocument();
  },
);

test("local development still renders the inbox", async () => {
  await page.viewport(1280, 720);
  const screen = await render(<InboxFixture available />);
  await expect
    .element(screen.getByRole("heading", { name: "Support inbox" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Refresh" }))
    .toBeVisible();
});
