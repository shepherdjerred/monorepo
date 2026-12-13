import { afterAll, beforeAll, expect, test, vi } from "vitest";
import sharp from "sharp";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { assetStore } from "#infrastructure/plex-presentation/assets.ts";
import type {
  Poster,
  Variant,
} from "#integrations/plex-presentation/client.ts";
import type { Section } from "./collections.ts";
import { fingerprint, reconcilePoster } from "./posters.ts";
import { badges, renderPoster } from "./overlay.ts";

let postgres: Awaited<ReturnType<typeof startMediaTestPostgres>>;
beforeAll(async () => {
  postgres = await startMediaTestPostgres();
});
afterAll(async () => {
  await postgres.close();
});

const section: Section = {
  serverMachineId: "server",
  sectionId: "1",
  sectionType: "movie",
};
const entry: Poster = {
  ratingKey: "7",
  type: "movie",
  guid: "plex://movie/example",
  thumb: "/library/metadata/7/thumb/90",
};
const key = { sectionId: "1", ratingKey: "7", serverMachineId: "server" };
const media: Variant[] = [
  {
    videoResolution: "4k",
    audioCodec: "eac3",
    Part: [{ Stream: [{ streamType: 1, colorTrc: "smpte2084" }] }],
  },
];

async function original(background: string) {
  return new Uint8Array(
    await sharp({
      create: { width: 400, height: 600, channels: 3, background },
    })
      .jpeg()
      .toBuffer(),
  );
}

test("a lost upload response resumes from a durable original and never stacks or overwrites later manual changes", async () => {
  const assets = assetStore(postgres.database);
  const clean = await original("#123456");
  let current = clean;
  let variants = media;
  let ambiguous = true;
  const client = {
    metadata: async () => entry,
    readPoster: async () => current,
    variants: async () => variants,
    uploadPoster: vi.fn(async (_id: string, bytes: Uint8Array<ArrayBuffer>) => {
      const backup = await assets.read(key);
      expect(backup?.originalHash).toBe(fingerprint(clean));
      expect(backup?.pendingHash).toBe(fingerprint(bytes));
      current = bytes;
      if (ambiguous) throw new Error("lost upload receipt");
    }),
  };
  const run = {
    assets,
    client,
    signal: new AbortController().signal,
    progress: vi.fn(),
  };
  expect(await reconcilePoster(run, section, entry)).toBe("wouldUpdate");
  expect(await assets.read(key)).toBeNull();
  expect(client.uploadPoster).not.toHaveBeenCalled();
  const authorized = { ...run, authorizeWrite: () => Promise.resolve() };
  await expect(reconcilePoster(authorized, section, entry)).rejects.toThrow(
    "lost upload receipt",
  );
  ambiguous = false;
  expect(await reconcilePoster(authorized, section, entry)).toBe("unchanged");
  expect(await reconcilePoster(authorized, section, entry)).toBe("unchanged");
  expect(client.uploadPoster).toHaveBeenCalledTimes(1);
  variants = [{ videoResolution: "1080", audioCodec: "aac" }];
  expect(await reconcilePoster(authorized, section, entry)).toBe("updated");
  const expected = await renderPoster(clean, variants, entry);
  expect(current).toEqual(expected);
  current = await original("#664422");
  expect(await reconcilePoster(authorized, section, entry)).toBe("manual");
  expect(client.uploadPoster).toHaveBeenCalledTimes(2);
});

test("legacy overlays and manual locks never reach poster upload or download", async () => {
  const assets = assetStore(postgres.database);
  const manual = {
    ...entry,
    ratingKey: "25",
    Field: [{ name: "thumb", locked: true }],
  };
  let metadata: Poster = manual;
  const client = {
    metadata: async () => metadata,
    readPoster: vi.fn(async () => new Uint8Array()),
    variants: async () => media,
    uploadPoster: vi.fn(() => Promise.resolve()),
  };
  const run = {
    assets,
    client,
    signal: new AbortController().signal,
    progress: vi.fn(),
    authorizeWrite: () => Promise.resolve(),
  };
  expect(await reconcilePoster(run, section, manual)).toBe("manual");
  metadata = { ...manual, Label: [{ tag: "Overlay" }] };
  expect(await reconcilePoster(run, section, manual)).toBe("legacyOverlay");
  expect(client.readPoster).not.toHaveBeenCalled();
  expect(client.uploadPoster).not.toHaveBeenCalled();
});

test("only configured ratings are drawn alongside high resolution, HDR and audio", () => {
  const movie = { ...entry, audienceRating: 8.7 };
  expect(badges(media, movie)).toEqual(["4K", "HDR", "DD+"]);
  expect(badges(media, movie, ["audienceRating"])).toEqual([
    "4K",
    "HDR",
    "DD+",
    "8.7/10",
  ]);
});
