import { z } from "zod";
import { PlexDecimalIdSchema as key } from "#shared/plex-events/contract.ts";
import {
  boundedBytes,
  endpoint,
  IntegrationError,
  request,
  type FetchTransport,
} from "#integrations/http.ts";
import { hasArtworkSignature } from "#shared/artwork/proxy.ts";

const MAX_POSTER = 8 * 1024 * 1024;
const labels = z.array(z.object({ tag: z.string() })).optional();
const item = z.object({
  ratingKey: key,
  guid: z.string().min(1),
  type: z.enum(["movie", "show"]),
  Guid: z.array(z.object({ id: z.string() })).optional(),
});
export type LibraryEntry = z.infer<typeof item>;
const collection = z.object({
  ratingKey: key,
  title: z.string(),
  type: z.literal("collection"),
  subtype: z.string(),
});
const collectionDetail = collection.extend({
  guid: z.string().min(1),
  smart: z.union([z.string(), z.boolean(), z.number()]).optional(),
  content: z.string().optional(),
  Label: labels,
});
export type CollectionDetail = z.infer<typeof collectionDetail>;

const stream = z.object({
  streamType: z.int(),
  DOVIPresent: z.boolean().optional(),
  colorTrc: z.string().optional(),
  displayTitle: z.string().optional(),
});
const variant = z.object({
  videoResolution: z.string().optional(),
  audioCodec: z.string().optional(),
  Part: z.array(z.object({ Stream: z.array(stream).optional() })).optional(),
});
export type Variant = z.infer<typeof variant>;
const poster = item.extend({
  thumb: z.string().optional(),
  Label: labels,
  Field: z
    .array(z.object({ name: z.string(), locked: z.boolean() }))
    .optional(),
  Media: z.array(variant).optional(),
  audienceRating: z.number().min(0).max(10).optional(),
  rating: z.number().min(0).max(10).optional(),
  userRating: z.number().min(0).max(10).optional(),
  leafCount: z.int().nonnegative().optional(),
});
export type Poster = z.infer<typeof poster>;
const episode = z.object({
  type: z.literal("episode"),
  ratingKey: key,
  grandparentRatingKey: key,
  Media: z.array(variant),
});
type PlexConfig = { baseUrl: string; token: string; clientIdentifier: string };
type Section = { sectionId: string; sectionType: "movie" | "show" };

export class PresentationClient {
  private readonly headers: Record<string, string>;
  constructor(
    private readonly config: PlexConfig,
    private readonly transport: FetchTransport = fetch,
  ) {
    this.headers = {
      Accept: "application/json",
      "X-Plex-Token": config.token,
      "X-Plex-Client-Identifier": config.clientIdentifier,
    };
  }

  /** Reject truncated or cross-library snapshots before diffing. */
  private async page<T extends { ratingKey: string }>(
    path: string,
    sectionId: string,
    entry: z.ZodType<T>,
    signal: AbortSignal,
  ) {
    const limit = /^library\/metadata\/\d+$/u.test(path) ? 1 : 2000;
    const url = endpoint(this.config.baseUrl, path);
    url.searchParams.set("includeGuids", "1");
    url.searchParams.set("X-Plex-Container-Start", "0");
    url.searchParams.set("X-Plex-Container-Size", String(limit + 1));
    const response = await request(this.transport, "plex", url, {
      headers: this.headers,
      signal,
    });
    const body = await boundedBytes(response, 16 * 1024 * 1024, "plex");
    const parsed = z
      .object({
        MediaContainer: z.object({
          size: z.int().nonnegative().max(limit),
          totalSize: z.int().optional(),
          librarySectionID: z.int().positive().optional(),
          Metadata: z
            .array(
              z.intersection(
                entry,
                z.object({ librarySectionID: z.int().positive().optional() }),
              ),
            )
            .optional(),
        }),
      })
      .safeParse(JSON.parse(new TextDecoder().decode(body)));
    if (!parsed.success) throw new IntegrationError("plex", "invalid-response");
    const {
      size,
      totalSize = size,
      librarySectionID,
      Metadata = [],
    } = parsed.data.MediaContainer;
    if (
      size !== totalSize ||
      Metadata.length !== size ||
      new Set(Metadata.map((m) => m.ratingKey)).size !== size ||
      (librarySectionID !== undefined &&
        String(librarySectionID) !== sectionId) ||
      Metadata.some(
        (m) =>
          m.librarySectionID !== undefined &&
          String(m.librarySectionID) !== sectionId,
      )
    )
      throw new IntegrationError("plex", "conflict");
    return Metadata;
  }

  async library(section: Section, signal: AbortSignal) {
    const prefix = "library/sections/" + key.parse(section.sectionId);
    const entries = await this.page(
      prefix + "/all",
      section.sectionId,
      item,
      signal,
    );
    if (
      entries.length === 0 ||
      entries.some((e) => e.type !== section.sectionType)
    )
      throw new IntegrationError("plex", "conflict");
    const collections = await this.page(
      prefix + "/collections",
      section.sectionId,
      collection,
      signal,
    );
    return { entries, collections };
  }

  async collection(section: Section, ratingKey: string, signal: AbortSignal) {
    const [found] = await this.page(
      "library/metadata/" + key.parse(ratingKey),
      section.sectionId,
      collectionDetail,
      signal,
    );
    if (found?.ratingKey !== ratingKey || found.subtype !== section.sectionType)
      throw new IntegrationError("plex", "conflict");
    return found;
  }

  async metadata(section: Section, entry: LibraryEntry, signal: AbortSignal) {
    const [found] = await this.page(
      "library/metadata/" + key.parse(entry.ratingKey),
      section.sectionId,
      poster,
      signal,
    );
    if (
      found?.ratingKey !== entry.ratingKey ||
      found.guid !== entry.guid ||
      found.type !== section.sectionType ||
      String(found.librarySectionID) !== section.sectionId
    )
      throw new IntegrationError("plex", "conflict");
    return found;
  }

  async variants(section: Section, entry: Poster, signal: AbortSignal) {
    if (entry.type === "movie") return entry.Media ?? [];
    const leaves = await this.page(
      "library/metadata/" + key.parse(entry.ratingKey) + "/allLeaves",
      section.sectionId,
      episode,
      signal,
    );
    if (
      leaves.length !== entry.leafCount ||
      leaves.some((e) => e.grandparentRatingKey !== entry.ratingKey)
    )
      throw new IntegrationError("plex", "conflict");
    return leaves.flatMap((e) => e.Media);
  }

  async readPoster(entry: Poster, signal: AbortSignal) {
    // Never forward a Plex credential to a URL supplied by provider metadata.
    const thumb = entry.thumb;
    if (
      thumb === undefined ||
      !/^\/library\/metadata\/\d+\/thumb\/\d+$/u.test(thumb) ||
      thumb.split("/")[3] !== entry.ratingKey
    )
      throw new IntegrationError("plex", "unsupported-target");
    const response = await request(
      this.transport,
      "plex",
      endpoint(this.config.baseUrl, thumb),
      { headers: this.headers, signal },
    );
    const bytes = await boundedBytes(response, MAX_POSTER, "plex");
    if (
      !hasArtworkSignature("image/jpeg", bytes) &&
      !hasArtworkSignature("image/png", bytes)
    )
      throw new IntegrationError("plex", "invalid-response");
    return bytes;
  }

  async uploadPoster(
    ratingKey: string,
    bytes: Uint8Array<ArrayBuffer>,
    signal: AbortSignal,
  ) {
    if (bytes.length > MAX_POSTER || !hasArtworkSignature("image/jpeg", bytes))
      throw new IntegrationError("plex", "invalid-response");
    const response = await request(
      this.transport,
      "plex",
      endpoint(
        this.config.baseUrl,
        "library/metadata/" + key.parse(ratingKey) + "/posters",
      ),
      {
        method: "POST",
        mutation: true,
        headers: { ...this.headers, "Content-Type": "image/jpeg" },
        body: bytes,
        signal,
      },
    );
    await response.body?.cancel();
  }
}
