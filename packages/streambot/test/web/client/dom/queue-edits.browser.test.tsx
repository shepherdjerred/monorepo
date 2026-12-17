import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act } from "react";
import { QueueList } from "@shepherdjerred/streambot/web/client/room/queue-list.tsx";
import { UNDO_MS } from "@shepherdjerred/streambot/web/client/room/use-queue-removal.ts";
import type {
  WebRoom,
  WebRoomPlayer,
} from "@shepherdjerred/streambot/web/shared/contracts.ts";
import { InRoom, listenPlayer, queued, roomWith } from "./fixtures.tsx";
import {
  advance,
  button,
  click,
  hasButton,
  mount,
  settle,
  stubFetch,
  type Call,
  type Mounted,
} from "./harness.ts";

function queueOf(revision: string, names: readonly string[]): WebRoom {
  return roomWith([
    listenPlayer({
      revision,
      queue: names.map((name) => ({
        ...queued(name),
        ...(name === "a"
          ? { artworkUrl: "https://i.ytimg.com/vi/abc/hqdefault.jpg" }
          : {}),
      })),
    }),
  ]);
}

const FOUR = queueOf("r1", ["a", "b", "c", "d"]);

let calls: Call[];
let view: Mounted;

function show(room: WebRoom) {
  const player: WebRoomPlayer | undefined = room.players[0];
  if (player === undefined) throw new Error("The room needs a player");
  return (
    <InRoom room={room}>
      <QueueList player={player} />
    </InRoom>
  );
}

function commands(): Call[] {
  return calls.filter((call) => call.url === "/api/commands");
}

function titles(): string[] {
  return [...view.container.querySelectorAll(".queue-item .queue-title")].map(
    (title) => title.textContent.replace(/^\d+\.\s*/u, ""),
  );
}

async function openMenu(name: string) {
  await click(button(view.container, "More for " + name));
}

beforeEach(async () => {
  calls = stubFetch();
  view = await mount(show(FOUR));
});

afterEach(async () => {
  await view.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("queue rows", () => {
  test("each row shows its artwork, or the glyph of its kind", () => {
    const thumbs = view.container.querySelectorAll(".queue-item .artwork");
    expect(thumbs).toHaveLength(4);
    expect(thumbs[0]?.getAttribute("src")).toBe(
      "https://i.ytimg.com/vi/abc/hqdefault.jpg",
    );
    expect(thumbs[1]?.textContent).toBe("♪");
  });

  test("Play next moves the item to the front of the list it was clicked in", async () => {
    await openMenu("c");
    await click(button(view.container, "Play next"));
    expect(commands().map((call) => call.body)).toMatchObject([
      { action: "move", from: 3, to: 1, revision: "r1" },
    ]);
  });

  test("the first item offers Play now but not Play next", async () => {
    await openMenu("a");
    expect(hasButton(view.container, "Play now")).toBe(true);
    expect(hasButton(view.container, "Play next")).toBe(false);
  });

  test("Play now skips the current item only after the move succeeded", async () => {
    await openMenu("c");
    await click(button(view.container, "Play now"));
    expect(commands().map((call) => call.body)).toMatchObject([
      { action: "move", from: 3, to: 1, revision: "r1" },
    ]);
    commands()[0]?.answer(200, { message: "Moved." });
    await settle();
    expect(commands()[1]?.body).toMatchObject({
      action: "skip",
      expectCurrent: "token-now",
    });
  });

  test("Play now does not skip when the move is refused", async () => {
    await openMenu("c");
    await click(button(view.container, "Play now"));
    commands()[0]?.answer(409, {
      code: "playback_changed",
      message: "Playback or the queue changed. Refresh and try again.",
    });
    await settle();
    expect(commands()).toHaveLength(1);
    expect(view.container.textContent).toContain("The queue changed");
  });

  test("dropping a dragged row moves it to the row it was dropped on", async () => {
    const rows = view.container.querySelectorAll(".queue-item");
    const handle = rows[3]?.querySelector(".queue-handle");
    const target = rows[0];
    if (handle === null || handle === undefined || target === undefined)
      throw new Error("The rows are missing");
    const transfer = new DataTransfer();
    await act(async () => {
      handle.dispatchEvent(
        new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }),
      );
      target.dispatchEvent(
        new DragEvent("dragover", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        }),
      );
      target.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        }),
      );
      await Promise.resolve();
    });
    await settle();
    expect(commands().map((call) => call.body)).toMatchObject([
      { action: "move", from: 4, to: 1, revision: "r1" },
    ]);
  });
});

describe("removing with Undo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  test("Remove hides the row and Undo brings it back without sending anything", async () => {
    await openMenu("b");
    await click(button(view.container, "Remove"));
    expect(titles()).toEqual(["a", "c", "d"]);
    expect(view.container.textContent).toContain("Removed “b”.");

    await click(button(view.container, "Undo"));
    await advance(UNDO_MS);
    expect(titles()).toEqual(["a", "b", "c", "d"]);
    expect(commands()).toHaveLength(0);
  });

  test("the removal is sent by token once the Undo window closes", async () => {
    await openMenu("b");
    await click(button(view.container, "Remove"));
    // Someone else moved "b" meanwhile; the removal follows the item, not its old place.
    await view.rerender(show(queueOf("r2", ["b", "a", "c", "d"])));
    expect(commands()).toHaveLength(0);

    await advance(UNDO_MS);
    expect(commands().map((call) => call.body)).toMatchObject([
      { action: "remove", position: 1, revision: "r2" },
    ]);
  });

  test("a second removal sends the first one at once", async () => {
    await openMenu("b");
    await click(button(view.container, "Remove"));
    await openMenu("c");
    await click(button(view.container, "Remove"));
    expect(commands().map((call) => call.body)).toMatchObject([
      { action: "remove", position: 2, revision: "r1" },
    ]);
    expect(view.container.textContent).toContain("Removed “c”.");
  });

  test("Select removes several back to front, each against the revision the room shows", async () => {
    await click(button(view.container, "Select items to remove"));
    for (const name of ["a", "c"]) {
      const box = view.container.querySelector<HTMLInputElement>(
        `input[aria-label="Select ${name}"]`,
      );
      await click(box);
    }
    await click(button(view.container, "Remove 2"));
    expect(titles()).toEqual(["b", "d"]);
    expect(view.container.textContent).toContain("Removed 2 items.");

    await advance(UNDO_MS);
    expect(commands().map((call) => call.body)).toMatchObject([
      { action: "remove", position: 3, revision: "r1" },
    ]);
    commands()[0]?.answer(200, { message: "Removed." });
    await settle();
    // The next step waits until the room shows the first removal.
    expect(commands()).toHaveLength(1);

    await view.rerender(show(queueOf("r2", ["a", "b", "d"])));
    await settle();
    expect(commands()[1]?.body).toMatchObject({
      action: "remove",
      position: 1,
      revision: "r2",
    });
  });

  test("a failed removal shows the rows again with a Retry", async () => {
    await openMenu("b");
    await click(button(view.container, "Remove"));
    await advance(UNDO_MS);
    commands()[0]?.failNetwork();
    await settle();
    expect(titles()).toEqual(["a", "b", "c", "d"]);
    expect(hasButton(view.container, "Retry")).toBe(true);
  });

  test("leaving the page sends a removal that is still held", async () => {
    await openMenu("b");
    await click(button(view.container, "Remove"));
    await view.unmount();
    await settle();
    expect(commands().map((call) => call.body)).toMatchObject([
      { action: "remove", position: 2, revision: "r1" },
    ]);
    view = await mount(show(FOUR));
  });
});
