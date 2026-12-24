import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePlaylist } from "@shepherdjerred/streambot/web/client/playlists/use-playlist.ts";
import { afterEach, expect, test, vi } from "vitest";
import { click, mount, perform, stubFetch } from "./harness.ts";

function Probe(props: { guildId: string }) {
  const playlist = usePlaylist(props.guildId, "p1", 0);
  return (
    <>
      <span data-status>{playlist.state.status}</span>
      <span data-title>
        {playlist.state.status === "done" ||
        playlist.state.status === "degraded"
          ? playlist.state.data.name
          : ""}
      </span>
      <span data-target>{JSON.stringify(playlist.target())}</span>
      <button type="button" onClick={playlist.refresh}>
        Refresh
      </button>
    </>
  );
}

afterEach(() => vi.unstubAllGlobals());

test("playlist refresh keeps its data on server failure and fails closed on concealed denial", async () => {
  const calls = stubFetch();
  const client = new QueryClient();
  const node = (guildId: string) => (
    <QueryClientProvider client={client}>
      <Probe guildId={guildId} />
    </QueryClientProvider>
  );
  const view = await mount(node("10"));
  await perform(() =>
    calls[0]?.answer(200, {
      id: "p1",
      name: "Private list",
      ownerId: "1",
      guildId: "10",
      revision: 4,
      count: 0,
      owned: true,
      kind: "music",
      coverItemId: null,
      items: [],
    }),
  );
  await vi.waitFor(() =>
    expect(view.container.querySelector("[data-title]")?.textContent).toBe(
      "Private list",
    ),
  );
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  await perform(() =>
    calls[1]?.answer(500, { code: "unavailable", message: "Unavailable" }),
  );
  await vi.waitFor(() =>
    expect(view.container.querySelector("[data-status]")?.textContent).toBe(
      "degraded",
    ),
  );
  expect(view.container.querySelector("[data-title]")?.textContent).toBe(
    "Private list",
  );
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  await perform(() =>
    calls[2]?.answer(404, { code: "playlist_missing", message: "Unavailable" }),
  );
  await vi.waitFor(() =>
    expect(view.container.querySelector("[data-status]")?.textContent).toBe(
      "error",
    ),
  );
  expect(view.container.querySelector("[data-title]")?.textContent).toBe("");
  expect(view.container.querySelector("[data-target]")?.textContent).toBe(
    "null",
  );
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(4));
  await perform(() =>
    calls[3]?.answer(500, { code: "unavailable", message: "Unavailable" }),
  );
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  expect(view.container.querySelector("[data-status]")?.textContent).toBe(
    "error",
  );
  expect(view.container.querySelector("[data-title]")?.textContent).toBe("");
  await click(view.container.querySelector("button"));
  await vi.waitFor(() => expect(calls).toHaveLength(5));
  await perform(() =>
    calls[4]?.answer(200, {
      id: "p1",
      name: "Restored",
      ownerId: "1",
      guildId: "10",
      revision: 5,
      count: 0,
      owned: true,
      kind: "music",
      coverItemId: null,
      items: [],
    }),
  );
  await vi.waitFor(() =>
    expect(view.container.querySelector("[data-title]")?.textContent).toBe(
      "Restored",
    ),
  );
  await view.rerender(node("11"));
  expect(view.container.querySelector("[data-target]")?.textContent).toBe(
    "null",
  );
  await view.unmount();
  client.clear();
});
