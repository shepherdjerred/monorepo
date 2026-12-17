import { z } from "zod";
import { musicSource } from "@shepherdjerred/streambot/music/service.ts";
import { queueBatch } from "@shepherdjerred/streambot/commands/queue-batch.ts";
import type { Source } from "@shepherdjerred/streambot/sources/source.ts";
import type {
  WebCommand,
  WebCommandResult,
} from "@shepherdjerred/streambot/web/shared/contracts.ts";
import { PlayReceipt, withTransport } from "./command/play-receipt.ts";
import type { WebPlayback } from "./playback.ts";
import type { WebSession } from "./session-store.ts";
import { Selections } from "./selections.ts";
import { WebError, requestInput } from "./errors.ts";
import { artworkMissing } from "./artwork.ts";
import { musicFeatureFlags } from "./room/capabilities.ts";
import { WebPlaylists } from "./music-playlists.ts";
import { ExternalMusicQueue } from "./music-links.ts";
import { MusicError } from "@shepherdjerred/streambot/music/errors.ts";
import { assertPlaylistFilesExist } from "@shepherdjerred/streambot/music/playlist-files.ts";

import type {
  MusicFeature,
  MusicPlaylistOrigin,
  MusicSelection,
} from "./music-owner.ts";
export class WebMusic {
  private readonly selections = new Selections<MusicSelection>();
  private readonly playlists = new WebPlaylists(this);
  private readonly links = new ExternalMusicQueue(this);
  constructor(readonly playback: WebPlayback) {}
  owner(session: WebSession, guildId: string) {
    return session.key + ":" + guildId;
  }
  async features(session: WebSession, guildId: string) {
    return await musicFeatureFlags(this.playback.deps, session, guildId);
  }
  async require(session: WebSession, guildId: string, feature: MusicFeature) {
    await this.playback.authorize(session, guildId);
    const features = await this.features(session, guildId);
    if (!features[feature])
      throw new WebError(
        403,
        "feature_disabled",
        "This music feature is not enabled in this server yet.",
      );
  }
  service() {
    const music = this.playback.deps.music;
    if (music === undefined) throw new Error("Music service is not wired");
    return music;
  }
  add(
    session: WebSession,
    guildId: string,
    sources: readonly Source[],
    feature: MusicFeature | MusicPlaylistOrigin = "catalog",
  ) {
    return this.selections.add(this.owner(session, guildId), {
      sources,
      feature: typeof feature === "string" ? feature : "playlists",
      ...(typeof feature === "string" ? {} : { origin: feature }),
    });
  }
  get(session: WebSession, guildId: string, id: string) {
    const selection = this.selections.get(this.owner(session, guildId), id);
    if (selection.origin !== undefined)
      this.playlists.sources(
        session,
        guildId,
        selection.origin.playlistId,
        selection.origin.revision,
      );
    return selection;
  }
  async handle(
    request: Request,
    url: URL,
    session: WebSession,
  ): Promise<Response | null> {
    if (url.pathname === "/api/playlists")
      return await this.playlists.handle(request, url, session);
    if (
      url.pathname !== "/api/music/matches" &&
      url.pathname !== "/api/music/artwork"
    )
      return null;
    const guildId = url.searchParams.get("guildId") ?? "";
    await this.playback.authorize(session, guildId);
    if (request.method !== "GET")
      throw new WebError(405, "method", "This method is not supported.");
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(30_000),
    ]);
    return url.pathname === "/api/music/matches"
      ? await this.matches(url, session, guildId, signal)
      : await musicArtwork(url.searchParams.get("id") ?? "", signal);
  }
  private async matches(
    url: URL,
    session: WebSession,
    guildId: string,
    signal: AbortSignal,
  ) {
    const selection = this.get(
      session,
      guildId,
      url.searchParams.get("selectionId") ?? "",
    );
    await this.require(session, guildId, selection.feature);
    const source = selection.sources[0];
    if (selection.sources.length !== 1 || source?.music === undefined)
      throw new WebError(400, "track_required", "Choose one song to match.");
    const track = source.music;
    const matches = await this.service().matches(track, signal);
    return Response.json(
      matches.map((match) => ({
        ...match,
        selectionId: this.add(
          session,
          guildId,
          [musicSource(track, match.url)],
          selection.origin ?? selection.feature,
        ),
      })),
    );
  }
  async execute(
    session: WebSession,
    input: Extract<WebCommand, { action: "play" }>,
    signal: AbortSignal,
  ): Promise<WebCommandResult | null> {
    const receipt = new PlayReceipt(input.transport);
    const selection = input.selection;
    if (selection.kind !== "music" && selection.kind !== "playlist")
      return await this.links.execute(session, input, receipt);
    const feature =
      selection.kind === "music"
        ? this.get(session, input.guildId, selection.id).feature
        : "playlists";
    await this.require(session, input.guildId, feature);
    const context = await this.playback.commandContext(session, input, {
      receipt,
    });
    try {
      const saved =
        selection.kind === "music"
          ? this.get(session, input.guildId, selection.id).sources
          : this.playlists.sources(
              session,
              input.guildId,
              selection.id,
              selection.revision,
            );
      // Shuffle reorders only this playlist's items; the room's queue keeps its order.
      const sources =
        selection.kind === "playlist" && input.order === "shuffle"
          ? shuffled(saved)
          : saved;
      await assertPlaylistFilesExist(sources);
      const result = await queueBatch({
        deps: context.commandDeps,
        sources: withTransport(sources, input.transport),
        userId: context.userId,
        placement: input.placement,
        signal,
        surface: "web",
      });
      return context.playResult(result.message);
    } finally {
      this.playback.deps.sessions.releaseUnused(
        context.guildId,
        context.channelId,
        context.playbackChannel,
      );
    }
  }
  cancelRoom(_session: WebSession, command: WebCommand) {
    if (command.action === "stop" || command.action === "clear")
      this.playback.deps.music?.loads.cancelRoom(
        command.guildId,
        command.channelId,
        command.playbackChannel ?? undefined,
      );
  }
}

/** A uniformly shuffled copy (Fisher–Yates); the input is left in its saved order. */
export function shuffled<T>(
  items: readonly T[],
  random: () => number = Math.random,
): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const value = copy[index];
    const swap = copy[other];
    if (value === undefined || swap === undefined) continue;
    copy[index] = swap;
    copy[other] = value;
  }
  return copy;
}

/** Identifiers, not arbitrary remote URLs, cross the artwork endpoint. */
async function musicArtwork(
  id: string,
  signal: AbortSignal,
): Promise<Response> {
  requestInput(z.uuid(), id);
  let url = new URL(
    "https://coverartarchive.org/release-group/" + id + "/front-250",
  );
  for (let redirects = 0; redirects < 5; redirects += 1) {
    if (
      url.protocol !== "https:" ||
      url.username !== "" ||
      url.password !== "" ||
      url.port !== "" ||
      !(
        url.hostname === "coverartarchive.org" ||
        url.hostname === "archive.org" ||
        url.hostname.endsWith(".archive.org")
      )
    )
      throw new Error("Unexpected artwork destination");
    const response = await fetch(url, { signal, redirect: "manual" });
    const location = response.headers.get("location");
    if (location !== null && response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (response.status === 404) {
      await response.body?.cancel();
      return artworkMissing();
    }
    if (!response.ok)
      throw new MusicError(
        503,
        "artwork_unavailable",
        "Album artwork is unavailable.",
      );
    const type = response.headers.get("content-type") ?? "";
    if (!/^image\/(?:jpeg|png|webp)$/u.test(type))
      throw new Error("Unexpected artwork type");
    return new Response(response.body, {
      headers: {
        "content-type": type,
        "cache-control": "private, max-age=3600",
      },
    });
  }
  throw new Error("Too many artwork redirects");
}
