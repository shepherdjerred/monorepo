import { expect, test } from "vitest";
import { PlexClient, type PlexItem } from "#integrations/plex.ts";
import { observeAssociatedWatchValue } from "./metadata.ts";

function clientFor(
  item: PlexItem,
  intercept?: (url: URL, init: RequestInit) => Response | undefined,
) {
  const calls: URL[] = [];
  const controller = new AbortController();
  const execution = {
    signal: controller.signal,
    checkpoint: () => {
      controller.signal.throwIfAborted();
      return Promise.resolve();
    },
  };
  const plex = new PlexClient(
    {
      baseUrl: "http://plex.invalid",
      token: "synthetic",
      clientIdentifier: "fixture",
    },
    (url, init) => {
      calls.push(url);
      return Promise.resolve(
        intercept?.(url, init) ??
          Response.json({ MediaContainer: { size: 1, Metadata: [item] } }),
      );
    },
  );
  return { plex, execution, controller, calls };
}

test.each([undefined, 0, 3])(
  "observes watch state and optional counter %s directly for bound ratingKey",
  async (viewCount) => {
    const item: PlexItem = {
      ratingKey: "10",
      type: "movie",
      title: "Synthetic",
      ...(viewCount === undefined ? {} : { viewCount }),
    };
    const { plex, execution, calls } = clientFor(item);
    expect(
      await observeAssociatedWatchValue(
        { plex, execution },
        { ratingKey: "10" },
      ),
    ).toEqual({
      watched: (viewCount ?? 0) > 0,
      viewCount: viewCount ?? null,
    });
    expect(calls.map((url) => url.pathname)).toEqual(["/library/metadata/10"]);
  },
);

test("rejects when Plex returns a different ratingKey", async () => {
  const item: PlexItem = {
    ratingKey: "77",
    type: "movie",
    title: "Other",
    viewCount: 1,
  };
  const { plex, execution } = clientFor(item);
  await expect(
    observeAssociatedWatchValue({ plex, execution }, { ratingKey: "10" }),
  ).rejects.toThrow("plex: invalid-response");
});

test("propagates cancellation during metadata read", async () => {
  const item: PlexItem = {
    ratingKey: "10",
    type: "movie",
    title: "Synthetic",
    viewCount: 0,
  };
  const reason = new Error("Synthetic cancelled observation");
  const { plex, execution, controller } = clientFor(item, () => {
    controller.abort(reason);
    return;
  });
  await expect(
    observeAssociatedWatchValue({ plex, execution }, { ratingKey: "10" }),
  ).rejects.toThrow("Synthetic cancelled observation");
});
