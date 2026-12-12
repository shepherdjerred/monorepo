import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { MemoryRouter } from "react-router";
import { InstallLanding } from "#src/routes/install-landing.tsx";

const fixture = vi.hoisted(() => {
  const session: {
    isError: boolean;
    isSuccess: boolean;
    data: undefined | { user: null | { analyticsUserId: string } };
  } = {
    isError: false,
    isSuccess: false,
    data: undefined,
  };
  return { session, complete: vi.fn() };
});

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => fixture.session,
  useMutation: () => ({ mutateAsync: fixture.complete }),
}));
vi.mock("#src/lib/query/trpc.ts", () => ({
  useTRPC: () => ({
    auth: { sessionState: { queryOptions: () => ({}) } },
    installAttribution: { complete: { mutationOptions: () => ({}) } },
  }),
}));
vi.mock("#src/lib/install-touch.ts", () => ({
  takeInstallTouch: vi.fn(),
}));

function Landing() {
  return (
    <MemoryRouter initialEntries={[`/installed?state=${"a".repeat(64)}`]}>
      <InstallLanding />
    </MemoryRouter>
  );
}

beforeEach(() => {
  fixture.complete.mockReset();
  fixture.session = { isError: false, isSuccess: false, data: undefined };
});
afterEach(async () => {
  await cleanup();
});

test.each(["error", "anonymous"])(
  "shows a usable fallback when the session is %s",
  async (status) => {
    fixture.session =
      status === "error"
        ? { isError: true, isSuccess: false, data: undefined }
        : { isError: false, isSuccess: true, data: { user: null } };
    const screen = await render(<Landing />);
    await expect
      .element(screen.getByRole("heading", { name: "Finish setup" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Continue setup" }))
      .toHaveAttribute("href", "/welcome");
    expect(fixture.complete).not.toHaveBeenCalled();
  },
);

test("a recovered session still completes the install exactly once", async () => {
  fixture.session = { isError: true, isSuccess: false, data: undefined };
  fixture.complete.mockResolvedValue({ outcome: "cancelled" });
  const screen = await render(<Landing />);
  await expect
    .element(screen.getByRole("heading", { name: "Finish setup" }))
    .toBeVisible();
  fixture.session = {
    isError: false,
    isSuccess: true,
    data: { user: { analyticsUserId: "account-a" } },
  };
  await screen.rerender(<Landing />);
  await vi.waitFor(() => expect(fixture.complete).toHaveBeenCalledTimes(1));
  await screen.rerender(<Landing />);
  expect(fixture.complete).toHaveBeenCalledTimes(1);
});
