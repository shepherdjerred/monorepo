import { Database } from "bun:sqlite";
import { describe, expect, test, vi } from "vitest";
import {
  PlayerCardManager,
  type CardOwner,
  type PlayerCardPort,
} from "@shepherdjerred/streambot/discord/player-card/player-card-manager.ts";
import type { PlayerCardPayload } from "@shepherdjerred/streambot/discord/player-card/player-card.ts";
import type { PlaybackView } from "@shepherdjerred/streambot/machine/view.ts";
import type { PosterInfo } from "@shepherdjerred/streambot/metadata/tmdb.ts";
import {
  SongArtwork,
  SongArtworkCache,
  songKey,
} from "@shepherdjerred/streambot/music/song-artwork.ts";
import type { LibraryEntry } from "@shepherdjerred/streambot/sources/library.ts";
import {
  ChannelIdSchema,
  GuildIdSchema,
  UserIdSchema,
} from "@shepherdjerred/streambot/types/ids.ts";

const GUILD = GuildIdSchema.parse("200000000000000001");
const VOICE = ChannelIdSchema.parse("200000000000000002");
const OTHER_VOICE = ChannelIdSchema.parse("200000000000000003");
const STATUS = ChannelIdSchema.parse("200000000000000004");
const REQUESTER = UserIdSchema.parse("100000000000000002");

const OWNER: CardOwner = { guildId: GUILD, voiceChannelId: VOICE };

/** Let the manager's serialized Discord-effect chain settle (several awaits deep). */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function streaming(
  title: string,
  over: Partial<PlaybackView> = {},
): PlaybackView {
  return {
    state: "streaming",
    current: {
      title,
      requesterId: REQUESTER,
      chapters: [],
      kind: "file",
      mediaKind: null,
      sourceId: `file:${title}`,
      durationSeconds: 600,
    },
    queue: [],
    loop: "off",
    volume: 100,
    positionSeconds: 5,
    ...over,
  };
}

/** Same view, but the current item points at a different underlying source. */
function withSourceId(view: PlaybackView, sourceId: string): PlaybackView {
  const current = view.current;
  if (current === null) {
    throw new Error("withSourceId needs a current item");
  }
  return { ...view, current: { ...current, sourceId } };
}

type Recorder = {
  port: PlayerCardPort;
  posts: {
    channelId: string;
    payload: PlayerCardPayload;
    owner: CardOwner | null;
  }[];
  edits: { messageId: string; payload: PlayerCardPayload }[];
  stripped: string[];
  removed: string[];
  registered: { messageId: string; owner: CardOwner }[];
  unregistered: string[];
  /** Make the next `post` fail (a transient Discord error / unsendable channel). */
  failNextPost: () => void;
  /** Make the next `post` hang until the returned deferred is resolved. */
  holdNextPost: () => { release: (messageId: string | null) => void };
  /** Make the next `edit` report the message as gone (deleted). */
  nextEditGone: () => void;
  /** Make every `edit` report a transient, retryable failure until cleared. */
  setEditsFailing: (failing: boolean) => void;
};

function recorder(): Recorder {
  const posts: Recorder["posts"] = [];
  const edits: Recorder["edits"] = [];
  const stripped: string[] = [];
  const removed: string[] = [];
  const registered: Recorder["registered"] = [];
  const unregistered: string[] = [];
  let nextId = 0;
  let editGone = false;
  let editsFailing = false;
  let postFails = false;
  let heldPost: PromiseWithResolvers<string | null> | null = null;
  return {
    posts,
    edits,
    stripped,
    removed,
    registered,
    unregistered,
    failNextPost: () => {
      postFails = true;
    },
    holdNextPost: () => {
      const deferred = Promise.withResolvers<string | null>();
      heldPost = deferred;
      return { release: deferred.resolve };
    },
    nextEditGone: () => {
      editGone = true;
    },
    setEditsFailing: (failing) => {
      editsFailing = failing;
    },
    port: {
      post: async (channelId, payload, owner) => {
        if (postFails) {
          postFails = false;
          return null;
        }
        nextId += 1;
        const messageId = `card-${String(nextId)}`;
        posts.push({ channelId, payload, owner });
        const held = heldPost;
        if (held !== null) {
          heldPost = null;
          // The caller decides when this send lands, so tests can interleave other work with a
          // post that is still in flight.
          const heldMessageId = await held.promise;
          if (heldMessageId !== null && owner !== null) {
            registered.push({ messageId: heldMessageId, owner });
          }
          return heldMessageId;
        }
        if (owner !== null) {
          registered.push({ messageId, owner });
        }
        return messageId;
      },
      edit: (_channelId, messageId, payload) => {
        if (editGone) {
          editGone = false;
          return Promise.resolve("gone");
        }
        if (editsFailing) {
          return Promise.resolve("failed");
        }
        edits.push({ messageId, payload });
        return Promise.resolve("ok");
      },
      strip: (_channelId, messageId) => {
        stripped.push(messageId);
        return Promise.resolve();
      },
      remove: (_channelId, messageId) => {
        removed.push(messageId);
        return Promise.resolve();
      },
      register: (messageId, owner) => {
        registered.push({ messageId, owner });
      },
      unregister: (messageId) => {
        unregistered.push(messageId);
      },
    },
  };
}

function harness(
  options: {
    enabled?: boolean;
    tickMs?: number;
    repostAfterMessages?: number;
    fetchPoster?: (
      title: string,
      year: number | null,
    ) => Promise<PosterInfo | null>;
    statusChannelId?: typeof STATUS | null;
    songArtwork?: SongArtwork;
    library?: readonly LibraryEntry[];
  } = {},
) {
  const rec = recorder();
  let current: PlaybackView = streaming("Heat (1995)");
  let tick: (() => void) | null = null;
  const manager = new PlayerCardManager({
    owner: OWNER,
    statusChannelId:
      options.statusChannelId === undefined ? STATUS : options.statusChannelId,
    port: rec.port,
    view: () => current,
    enabled: options.enabled ?? true,
    tickMs: options.tickMs ?? 10_000,
    repostAfterMessages: options.repostAfterMessages ?? 5,
    ...(options.fetchPoster === undefined
      ? {}
      : { fetchPoster: options.fetchPoster }),
    ...(options.songArtwork === undefined
      ? {}
      : { songArtwork: () => options.songArtwork }),
    ...(options.library === undefined
      ? {}
      : { library: () => options.library ?? [] }),
    schedule: (fn) => {
      tick = fn;
      return () => {
        tick = null;
      };
    },
  });
  return {
    manager,
    rec,
    setView: (next: PlaybackView) => {
      current = next;
    },
    fireTick: () => {
      tick?.();
    },
    hasTick: () => tick !== null,
  };
}

describe("posting a card", () => {
  test("posts when a title reaches streaming, registered to its session", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toHaveLength(1);
    expect(h.rec.posts[0]?.channelId).toBe(STATUS);
    expect(h.rec.posts[0]?.owner).toEqual(OWNER);
    expect(h.rec.registered[0]).toEqual({ messageId: "card-1", owner: OWNER });
  });

  test("does not post before anything is streaming", async () => {
    const h = harness();
    h.setView(streaming("Heat (1995)", { state: "resolving" }));
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toEqual([]);
  });

  test("no status channel means no card at all", async () => {
    const h = harness({ statusChannelId: null });
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toEqual([]);
    expect(h.hasTick()).toBe(false);
  });
});

describe("keeping one card per track", () => {
  test("re-renders in place while the same track plays", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.setView(streaming("Heat (1995)", { positionSeconds: 120 }));
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toHaveLength(1);
    expect(h.rec.edits).toHaveLength(1);
    expect(h.rec.edits[0]?.messageId).toBe("card-1");
  });

  test("skips the edit when nothing visible changed", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.manager.refresh();
    h.manager.refresh();
    await flush();
    expect(h.rec.edits).toEqual([]);
  });

  test("a crash retry dropping out of streaming keeps the same card", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.setView(streaming("Heat (1995)", { state: "resolving" }));
    h.manager.refresh();
    await flush();
    h.setView(streaming("Heat (1995)", { positionSeconds: 200 }));
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toHaveLength(1);
    expect(h.rec.stripped).toEqual([]);
  });

  test("leaves the old card intact while the next track is still resolving", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    // The machine exposes the NEXT item as `current` before it starts streaming. Re-rendering here
    // would rewrite track A's card with track B's title, and beginTrack would then strip that
    // rewritten card and post another — two B cards, no A card.
    h.setView(
      streaming("Sneakers (1992)", {
        state: "resolving",
        positionSeconds: null,
      }),
    );
    h.manager.refresh();
    await flush();
    expect(h.rec.edits).toEqual([]);
    expect(h.rec.posts).toHaveLength(1);

    h.setView(streaming("Sneakers (1992)"));
    h.manager.refresh();
    await flush();
    expect(h.rec.stripped).toEqual(["card-1"]);
    expect(h.rec.posts).toHaveLength(2);
    // Exactly one card per track: A's survives as history, B gets a single live card.
    expect(h.rec.posts[0]?.payload.embed?.title).toBe("▶️ Heat (1995)");
    expect(h.rec.posts[1]?.payload.embed?.title).toBe("▶️ Sneakers (1992)");
  });

  test("two different files sharing a title still get their own cards", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.setView(
      withSourceId(
        streaming("Heat (1995)"),
        "file:/media/movies/heat-remux.mkv",
      ),
    );
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toHaveLength(2);
    expect(h.rec.stripped).toEqual(["card-1"]);
  });

  test("a session going idle still re-renders the card", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.setView({
      ...streaming("Heat (1995)"),
      state: "waiting",
      current: null,
      positionSeconds: null,
    });
    h.manager.refresh();
    await flush();
    expect(h.rec.edits.at(-1)?.payload.embed?.description).toContain(
      "💤 Waiting for the next video…",
    );
  });

  test("a new title retires the old card and posts a fresh one", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.setView(streaming("Sneakers (1992)"));
    h.manager.refresh();
    await flush();
    expect(h.rec.stripped).toEqual(["card-1"]);
    expect(h.rec.posts).toHaveLength(2);
    expect(h.rec.posts[1]?.payload.embed?.title).toBe("▶️ Sneakers (1992)");
  });

  test("a transient edit failure is retried, not cached as delivered", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();

    h.rec.setEditsFailing(true);
    h.setView(streaming("Heat (1995)", { positionSeconds: 120 }));
    h.manager.refresh();
    await flush();
    expect(h.rec.edits).toEqual([]);
    // The card still exists, so a failure must not be mistaken for a deletion.
    expect(h.rec.posts).toHaveLength(1);

    // Same view again once Discord recovers: the undelivered payload must NOT have been cached, or
    // this identical render would be skipped and the card would stay stale forever.
    h.rec.setEditsFailing(false);
    h.manager.refresh();
    await flush();
    expect(h.rec.edits).toHaveLength(1);
    expect(h.rec.edits[0]?.payload.embed?.description).toContain(
      "`2:00 / 10:00`",
    );
  });

  test("re-posts when the card is deleted out from under us", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.rec.nextEditGone();
    h.setView(streaming("Heat (1995)", { positionSeconds: 120 }));
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toHaveLength(2);
  });
});

describe("in-flight posts", () => {
  test("a failed post is retried on the next refresh", async () => {
    const h = harness();
    h.rec.failNextPost();
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toEqual([]);

    // Without forgetting the track, every later refresh would take the edit path — which has no
    // message to edit — and this track would silently never get a card.
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toHaveLength(1);
    expect(h.rec.posts[0]?.payload.embed?.title).toBe("▶️ Heat (1995)");
  });

  test("a stale failed post does not cancel the newer track", async () => {
    const h = harness();
    const held = h.rec.holdNextPost();
    h.manager.refresh();
    await flush(); // A's send is now in flight

    h.setView(streaming("Sneakers (1992)"));
    h.manager.refresh(); // B records its track key while A is still sending

    held.release(null);
    await flush();

    // A's failure must only clear A's key. Clobbering B's newer key makes B's queued task bail and
    // leaves it permanently cardless when ticking is disabled.
    expect(h.rec.posts).toHaveLength(2);
    expect(h.rec.posts[1]?.payload.embed?.title).toBe("▶️ Sneakers (1992)");
    expect(h.rec.registered).toEqual([{ messageId: "card-2", owner: OWNER }]);
  });

  test("rapid track changes leave exactly one live card", async () => {
    const h = harness();
    const held = h.rec.holdNextPost();
    h.manager.refresh();
    await flush(); // A's send is now in flight, not yet landed

    h.setView(streaming("Sneakers (1992)"));
    h.manager.refresh(); // B: superseded before it runs
    h.setView(streaming("Ronin (1998)"));
    h.manager.refresh(); // C: the one that should win

    held.release("card-1");
    await flush();

    // B's queued post bails (a newer track won); C strips A's card and posts its own. Without the
    // in-tail read, both B and C would have captured a null previous id and left A's card up with
    // working controls and nobody tracking it.
    expect(h.rec.posts).toHaveLength(2);
    expect(h.rec.posts[1]?.payload.embed?.title).toBe("▶️ Ronin (1998)");
    expect(h.rec.stripped).toEqual(["card-1"]);
  });

  test("finalize drains a post that is still in flight and retires its card", async () => {
    const h = harness();
    const held = h.rec.holdNextPost();
    h.manager.refresh();
    await flush(); // the send is in flight

    // Teardown lands while the send is in flight: `messageId` is null right now, but the post will
    // produce a real card moments later. Finalization has to wait for it.
    const finalized = h.manager.finalize();
    held.release("card-1");
    await finalized;

    expect(h.rec.edits.at(-1)?.payload.embed?.description).toContain(
      "⏹️ Stopped.",
    );
    expect(h.rec.edits.at(-1)?.payload.rows).toEqual([]);
    expect(h.rec.unregistered).toEqual(["card-1"]);
  });

  test("a track change queued behind finalize cannot retire the last card", async () => {
    const h = harness();
    const held = h.rec.holdNextPost();
    h.manager.refresh();
    await flush(); // first card in flight
    h.setView(streaming("Sneakers (1992)"));
    h.manager.refresh(); // a second card queued behind it

    const finalized = h.manager.finalize();
    held.release("card-1");
    await finalized;

    // The queued second post must not strip the first card and then discover that teardown blocks
    // its replacement. Finalization owns the last edit and leaves the original as stopped history.
    expect(h.rec.posts).toHaveLength(1);
    expect(h.rec.stripped).toEqual([]);
    expect(h.rec.edits).toHaveLength(1);
    expect(h.rec.edits[0]?.payload.embed?.description).toContain("⏹️ Stopped.");
    expect(h.rec.unregistered).toEqual(["card-1"]);
  });
});

describe("ticking", () => {
  test("the tick advances the rendered position", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.setView(streaming("Heat (1995)", { positionSeconds: 425 }));
    h.fireTick();
    await flush();
    expect(h.rec.edits[0]?.payload.embed?.description).toContain(
      "`7:05 / 10:00`",
    );
  });

  test("tickMs of 0 schedules no timer", () => {
    expect(harness({ tickMs: 0 }).hasTick()).toBe(false);
  });
});

describe("re-posting when chat buries the card", () => {
  test("re-posts after the configured number of messages", async () => {
    const h = harness({ repostAfterMessages: 3 });
    h.manager.refresh();
    await flush();
    h.manager.onChannelMessage("msg-1");
    h.manager.onChannelMessage("msg-2");
    await flush();
    expect(h.rec.removed).toEqual([]);
    h.manager.onChannelMessage("msg-3");
    await flush();
    expect(h.rec.removed).toEqual(["card-1"]);
    expect(h.rec.posts).toHaveLength(2);
  });

  test("the card's own message does not count toward burying it", async () => {
    const h = harness({ repostAfterMessages: 1 });
    h.manager.refresh();
    await flush();
    h.manager.onChannelMessage("card-1");
    await flush();
    expect(h.rec.posts).toHaveLength(1);
    expect(h.rec.removed).toEqual([]);
  });

  test("repostAfterMessages of 0 disables re-posting", async () => {
    const h = harness({ repostAfterMessages: 0 });
    h.manager.refresh();
    await flush();
    for (let i = 0; i < 20; i += 1) {
      h.manager.onChannelMessage(`msg-${String(i)}`);
    }
    await flush();
    expect(h.rec.posts).toHaveLength(1);
  });

  test("does not re-post a card after playback has advanced to another track", async () => {
    const h = harness({ repostAfterMessages: 1 });
    h.manager.refresh();
    await flush();

    // The queued repost still targets A's message, but `refresh()` moves the current track to B
    // before that queued task runs. Only B's normal begin-track task may replace A's card.
    h.manager.onChannelMessage("msg-1");
    h.setView(streaming("Sneakers (1992)"));
    h.manager.refresh();
    await flush();

    expect(h.rec.removed).toEqual([]);
    expect(h.rec.posts).toHaveLength(2);
    expect(h.rec.posts[1]?.payload.embed?.title).toBe("▶️ Sneakers (1992)");
    expect(h.rec.stripped).toEqual(["card-1"]);
  });

  test("a re-post queued behind finalize cannot delete the last card", async () => {
    const h = harness({ repostAfterMessages: 1 });
    h.manager.refresh();
    await flush();

    h.manager.onChannelMessage("msg-1");
    await h.manager.finalize();

    expect(h.rec.removed).toEqual([]);
    expect(h.rec.posts).toHaveLength(1);
    expect(h.rec.edits).toHaveLength(1);
    expect(h.rec.edits[0]?.payload.embed?.description).toContain("⏹️ Stopped.");
  });
});

describe("posters", () => {
  test("a poster that arrives late is applied to the card it was fetched for", async () => {
    const pending = Promise.withResolvers<PosterInfo | null>();
    const h = harness({ fetchPoster: () => pending.promise });
    h.manager.refresh();
    await flush();
    expect(h.rec.posts[0]?.payload.embed?.thumbnailUrl).toBeNull();

    pending.resolve({ posterUrl: "https://img/heat.jpg", tmdbTitle: "Heat" });
    await flush();
    expect(h.rec.edits.at(-1)?.payload.embed?.thumbnailUrl).toBe(
      "https://img/heat.jpg",
    );
  });

  test("a poster resolving after the track changed is discarded", async () => {
    const pending = Promise.withResolvers<PosterInfo | null>();
    let calls = 0;
    const h = harness({
      fetchPoster: () => {
        calls += 1;
        // Only the first lookup is left pending; later tracks resolve immediately with nothing.
        return calls === 1 ? pending.promise : Promise.resolve(null);
      },
    });
    h.manager.refresh();
    await flush();
    h.setView(streaming("Sneakers (1992)"));
    h.manager.refresh();
    await flush();

    pending.resolve({ posterUrl: "https://img/heat.jpg", tmdbTitle: "Heat" });
    await flush();
    for (const edit of h.rec.edits) {
      expect(edit.payload.embed?.thumbnailUrl).not.toBe("https://img/heat.jpg");
    }
  });

  test("no poster is fetched for a non-file source", async () => {
    let called = false;
    const h = harness({
      fetchPoster: () => {
        called = true;
        return Promise.resolve(null);
      },
    });
    h.setView(
      streaming("Some Video", {
        current: {
          title: "Some Video",
          requesterId: REQUESTER,
          chapters: [],
          kind: "url",
          mediaKind: null,
          sourceId: "url:Some Video",
          durationSeconds: null,
        },
      }),
    );
    h.manager.refresh();
    await flush();
    expect(called).toBe(false);
  });
});

describe("session moves", () => {
  test("re-registers the live card against the new voice channel", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.manager.reown(OTHER_VOICE);
    expect(h.rec.registered.at(-1)).toEqual({
      messageId: "card-1",
      owner: { guildId: GUILD, voiceChannelId: OTHER_VOICE },
    });
  });
});

describe("finalize", () => {
  test("renders a control-less final card and stops routing clicks", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    await h.manager.finalize();
    const final = h.rec.edits.at(-1)?.payload;
    expect(final?.rows).toEqual([]);
    expect(final?.select).toBeNull();
    expect(final?.embed?.description).toContain("⏹️ Stopped.");
    expect(h.rec.unregistered).toEqual(["card-1"]);
    expect(h.hasTick()).toBe(false);
  });

  test("later refreshes and ticks are inert", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    await h.manager.finalize();
    const editsAfterFinalize = h.rec.edits.length;
    h.setView(streaming("Sneakers (1992)"));
    h.manager.refresh();
    h.manager.onChannelMessage("msg-1");
    await flush();
    expect(h.rec.edits).toHaveLength(editsAfterFinalize);
    expect(h.rec.posts).toHaveLength(1);
  });

  test("a queued render cannot preempt the final edit", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.setView(streaming("Heat (1995)", { positionSeconds: 90 }));

    h.manager.refresh();
    await h.manager.finalize();

    expect(h.rec.edits).toHaveLength(1);
    expect(h.rec.edits[0]?.payload.embed?.description).toContain("⏹️ Stopped.");
  });

  test("falls back to stripping controls when the final edit fails", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    h.rec.setEditsFailing(true);
    await h.manager.finalize();
    // A dead session has nothing left to retry with, so leaving live-looking buttons is not an
    // option — the smaller components-only edit is the fallback.
    expect(h.rec.stripped).toEqual(["card-1"]);
  });

  test("is safe to call twice", async () => {
    const h = harness();
    h.manager.refresh();
    await flush();
    await h.manager.finalize();
    await h.manager.finalize();
    expect(h.rec.unregistered).toEqual(["card-1"]);
  });
});

describe("card disabled by config", () => {
  test("posts unowned, so the click-routing table never grows", async () => {
    const h = harness({ enabled: false });
    h.manager.refresh();
    await flush();
    expect(h.rec.posts).toHaveLength(1);
    expect(h.rec.posts[0]?.owner).toBeNull();
    expect(h.rec.registered).toEqual([]);
  });

  test("waits for the poster so the one-shot announcement carries it", async () => {
    const pending = Promise.withResolvers<PosterInfo | null>();
    const h = harness({ enabled: false, fetchPoster: () => pending.promise });
    h.manager.refresh();
    await flush();
    // Nothing is posted yet: this mode never edits, so the poster has to be in hand up front.
    expect(h.rec.posts).toEqual([]);

    pending.resolve({ posterUrl: "https://img/heat.jpg", tmdbTitle: "Heat" });
    await flush();
    expect(h.rec.posts).toHaveLength(1);
    expect(h.rec.posts[0]?.payload.embed?.imageUrl).toBe(
      "https://img/heat.jpg",
    );
    expect(h.rec.edits).toEqual([]);
  });

  test("posts a plain announcement per track and never edits or ticks", async () => {
    const h = harness({ enabled: false });
    expect(h.hasTick()).toBe(false);
    h.manager.refresh();
    await flush();
    h.setView(streaming("Heat (1995)", { positionSeconds: 300 }));
    h.manager.refresh();
    await flush();
    h.setView(streaming("Sneakers (1992)"));
    h.manager.refresh();
    await flush();

    expect(h.rec.posts.map((post) => post.payload.content)).toEqual([
      `▶️ Now playing **Heat (1995)** (requested by <@${REQUESTER}>)`,
      `▶️ Now playing **Sneakers (1992)** (requested by <@${REQUESTER}>)`,
    ]);
    expect(h.rec.edits).toEqual([]);
    expect(h.rec.stripped).toEqual([]);
  });
});

function playingFile(title: string, filePath: string): PlaybackView {
  const base = streaming(title);
  if (base.current === null) throw new Error("streaming needs a current item");
  return {
    ...base,
    current: {
      ...base.current,
      sourceId: `file:${filePath}`,
      source: { kind: "file", path: filePath, title },
    },
  };
}

function songArt(releaseGroups: readonly string[]) {
  const cache = new SongArtworkCache(new Database(":memory:"));
  const lookup = vi.fn(() => Promise.resolve(releaseGroups));
  const art = new SongArtwork(cache, {
    releaseGroups: lookup,
    fetch: vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 307 })),
  });
  return { art, cache, lookup };
}

describe("song covers", () => {
  const GROUP = "aa997ea0-2936-40bd-884d-3af8a0e064dc";
  const SONG_PATH = "/data/music/Maroon 5 - Payphone (Plankton Cover).flac";
  const SONG_TITLE = "Maroon 5 - Payphone (Plankton Cover)";
  const LIBRARY: readonly LibraryEntry[] = [
    {
      title: SONG_TITLE,
      path: SONG_PATH,
      relativePath: "Maroon 5 - Payphone (Plankton Cover).flac",
      library: "music",
    },
  ];

  test("a local song shows its Cover Art Archive cover and never asks TMDB", async () => {
    const fetchPoster = vi.fn(() =>
      Promise.resolve({ posterUrl: "https://img/movie.jpg", tmdbTitle: "x" }),
    );
    const { art, lookup } = songArt([GROUP]);
    const h = harness({ fetchPoster, songArtwork: art, library: LIBRARY });
    h.setView(playingFile(SONG_TITLE, SONG_PATH));
    h.manager.refresh();
    await flush();

    expect(fetchPoster).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledWith(
      "Maroon 5",
      "Payphone",
      expect.anything(),
    );
    expect(h.rec.edits.at(-1)?.payload.embed?.thumbnailUrl).toBe(
      `https://coverartarchive.org/release-group/${GROUP}/front-250`,
    );
  });

  test("a cached cover is used without asking MusicBrainz", async () => {
    const { art, cache, lookup } = songArt([]);
    cache.write(songKey({ artist: "Maroon 5", title: "Payphone" }), GROUP);
    const h = harness({ songArtwork: art, library: LIBRARY });
    h.setView(playingFile(SONG_TITLE, SONG_PATH));
    h.manager.refresh();
    await flush();

    expect(lookup).not.toHaveBeenCalled();
    expect(h.rec.edits.at(-1)?.payload.embed?.thumbnailUrl).toBe(
      `https://coverartarchive.org/release-group/${GROUP}/front-250`,
    );
  });

  test("a song with no cover gets no thumbnail rather than a movie poster", async () => {
    const fetchPoster = vi.fn(() =>
      Promise.resolve({ posterUrl: "https://img/movie.jpg", tmdbTitle: "x" }),
    );
    const { art } = songArt([]);
    const h = harness({ fetchPoster, songArtwork: art, library: LIBRARY });
    h.setView(playingFile(SONG_TITLE, SONG_PATH));
    h.manager.refresh();
    await flush();

    expect(fetchPoster).not.toHaveBeenCalled();
    expect(h.rec.posts[0]?.payload.embed?.thumbnailUrl).toBeNull();
    expect(h.rec.edits).toEqual([]);
  });

  test("a local video still uses its TMDB poster", async () => {
    const fetchPoster = vi.fn(() =>
      Promise.resolve({ posterUrl: "https://img/heat.jpg", tmdbTitle: "Heat" }),
    );
    const { art, lookup } = songArt([GROUP]);
    const h = harness({ fetchPoster, songArtwork: art, library: LIBRARY });
    h.setView(playingFile("Heat (1995)", "/media/movies/Heat (1995).mkv"));
    h.manager.refresh();
    await flush();

    expect(fetchPoster).toHaveBeenCalledWith("Heat", 1995);
    expect(lookup).not.toHaveBeenCalled();
    expect(h.rec.edits.at(-1)?.payload.embed?.thumbnailUrl).toBe(
      "https://img/heat.jpg",
    );
  });
});
