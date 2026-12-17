import { afterEach, expect, test, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PlaylistKind } from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import { PlaylistPage } from "@shepherdjerred/streambot/web/client/playlists/playlist-page.tsx";
import { PlaylistsPage } from "@shepherdjerred/streambot/web/client/playlists/playlists-page.tsx";
import { InRoom, listenPlayer, roomWith } from "./fixtures.tsx";
import {
  button,
  click,
  hasButton,
  mount,
  perform,
  settle,
  stubFetch,
  type Call,
  type Mounted,
} from "./harness.ts";

const ITEMS = [
  "0b0c7e3e-2c1c-4a63-9c8e-0a3f6f1c9d11",
  "1b0c7e3e-2c1c-4a63-9c8e-0a3f6f1c9d12",
];

function playlistPage(kind: PlaylistKind, owned = true) {
  return {
    id: "p1",
    name: "Evening favorites",
    ownerId: "1",
    guildId: null,
    revision: 4,
    count: 2,
    owned,
    kind,
    coverItemId: null,
    artworkUrl: "https://i.ytimg.com/vi/a/hqdefault.jpg",
    offset: 0,
    items: ITEMS.map((id, index) => ({
      id,
      title: "Song " + String(index + 1),
      selectionId: "s" + String(index),
      artworkUrl: "https://i.ytimg.com/vi/" + String(index) + "/hqdefault.jpg",
    })),
  };
}

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  vi.unstubAllGlobals();
});

async function openPlaylist(
  kind: PlaylistKind,
  owned = true,
): Promise<{ view: Mounted; calls: Call[] }> {
  const calls = stubFetch();
  const mounted = await mount(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/playlists/p1"]}>
        <InRoom room={roomWith([listenPlayer()])}>
          <Routes>
            <Route path="/playlists/:id" element={<PlaylistPage />} />
          </Routes>
        </InRoom>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  view = mounted;
  await settle();
  const load = calls.find((call) => call.url.includes("/api/playlists"));
  await perform(() => load?.answer(200, playlistPage(kind, owned)));
  await vi.waitFor(() =>
    expect(mounted.container.textContent).toContain("Evening favorites"),
  );
  return { view: mounted, calls };
}

test("a playlist reads like an album until its owner chooses Edit", async () => {
  const { view: page } = await openPlaylist("music");
  const root = page.container;
  expect(root.textContent).toContain("Music playlist");
  expect(root.textContent).toContain("2 songs · Private");
  expect(hasButton(root, "Move Song 1 up")).toBe(false);
  expect(root.querySelector('form[aria-label="Add local music"]')).toBeNull();
  expect(hasButton(root, "Choose cover…")).toBe(false);
  // Every row plays the playlist's way: Listen only.
  expect(root.querySelectorAll('button[data-action="listen"]').length).toBe(3);
  expect(root.querySelectorAll('button[data-action="watch"]').length).toBe(0);

  const edit = button(root, "Edit");
  expect(edit.getAttribute("aria-pressed")).toBe("false");
  await click(edit);
  expect(button(root, "Done").getAttribute("aria-pressed")).toBe("true");
  expect(hasButton(root, "Move Song 1 down")).toBe(true);
  expect(hasButton(root, "Remove Song 2 from this playlist")).toBe(true);
  expect(
    root.querySelector('form[aria-label="Add local music"]'),
  ).not.toBeNull();
  expect(hasButton(root, "Choose cover…")).toBe(true);

  await click(button(root, "Done"));
  expect(hasButton(root, "Move Song 1 down")).toBe(false);
});

test("Shuffle plays the whole playlist shuffled on its destination", async () => {
  const { view: page, calls } = await openPlaylist("video");
  const root = page.container;
  expect(root.textContent).toContain("Video playlist");
  const shuffle = root.querySelector('button[data-action="shuffle"]');
  await click(shuffle);
  const command = calls.find((call) => call.url.includes("/api/commands"));
  expect(command?.body).toMatchObject({
    action: "play",
    transport: "watch",
    order: "shuffle",
    selection: { kind: "playlist", id: "p1", revision: 4 },
  });
  const inOrder = [...root.querySelectorAll("button")].find((candidate) =>
    candidate.textContent.includes("Play in order"),
  );
  expect(inOrder?.dataset["action"]).toBe("watch");
});

test("a video playlist's edit tools leave out local music, and a shared one has no Edit", async () => {
  const { view: video } = await openPlaylist("video");
  await click(button(video.container, "Edit"));
  expect(
    video.container.querySelector('form[aria-label="Add local music"]'),
  ).toBeNull();
  expect(hasButton(video.container, "Choose cover…")).toBe(true);
  await video.unmount();
  view = undefined;
  vi.unstubAllGlobals();
  const { view: shared } = await openPlaylist("music", false);
  expect(hasButton(shared.container, "Edit")).toBe(false);
});

test("the cover picker offers each item's artwork and saves the pick", async () => {
  const { view: page, calls } = await openPlaylist("music");
  await click(button(page.container, "Edit"));
  await click(button(page.container, "Choose cover…"));
  const dialog = document.querySelector("dialog[open]");
  if (dialog === null) throw new Error("No cover dialog");
  const options = dialog.querySelectorAll('input[name="playlist-cover"]');
  expect(options).toHaveLength(3);
  const second = options[2];
  if (!(second instanceof HTMLInputElement)) throw new TypeError("No option");
  await click(second);
  await perform(() => {
    dialog.querySelector("form")?.requestSubmit();
  });
  const sent = calls.findLast((call) => call.init?.method === "POST");
  expect(sent?.body).toMatchObject({
    action: "cover",
    id: "p1",
    revision: 4,
    itemId: ITEMS[1],
  });
});

test("New playlist asks for Music or Video and sends the kind", async () => {
  const calls = stubFetch();
  view = await mount(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/playlists"]}>
        <InRoom room={roomWith([])}>
          <Routes>
            <Route path="/playlists" element={<PlaylistsPage />} />
          </Routes>
        </InRoom>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await settle();
  const root = view.container;
  // Lists come first; nothing to fill in until New playlist is chosen.
  expect(root.querySelector("input")).toBeNull();
  expect(
    [...root.querySelectorAll("h2")].map((heading) => heading.textContent),
  ).toEqual(["Your playlists", "Shared in this server"]);
  await click(
    [...root.querySelectorAll("button")].find((candidate) =>
      candidate.textContent.includes("New playlist"),
    ),
  );
  const dialog = document.querySelector("dialog[open]");
  if (dialog === null) throw new Error("No dialog");
  const kinds = dialog.querySelectorAll('input[name="playlist-kind"]');
  expect([...kinds].map((input) => input.getAttribute("value"))).toEqual([
    "music",
    "video",
  ]);
  // Without a name or a link, the form explains instead of asking the server.
  await perform(() => {
    dialog.querySelector("form")?.requestSubmit();
  });
  expect(dialog.textContent).toContain("Name the playlist");
  await click(kinds[1]);
  const name = dialog.querySelector(
    'input:not([type="radio"]):not([type="url"])',
  );
  if (!(name instanceof HTMLInputElement)) throw new TypeError("No name field");
  await perform(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(name, "Movie night");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await perform(() => {
    dialog.querySelector("form")?.requestSubmit();
  });
  const sent = calls.findLast((call) => call.init?.method === "POST");
  expect(sent?.body).toMatchObject({
    action: "create",
    kind: "video",
    name: "Movie night",
  });
});
