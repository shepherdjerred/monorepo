import { createHash } from "node:crypto";
import { IntegrationError } from "#integrations/http.ts";
import type { AssetStore } from "#infrastructure/plex-presentation/assets.ts";
import type {
  LibraryEntry,
  Poster,
  PresentationClient,
} from "#integrations/plex-presentation/client.ts";
import type { PosterOutcome } from "#shared/plex-presentation/contract.ts";
import type { PresentationRun, Section } from "./collections.ts";
import { renderPoster } from "./overlay.ts";

export function fingerprint(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function legacy(item: Poster) {
  return item.Label?.some((label) => label.tag === "Overlay") === true;
}

function locked(item: Poster) {
  return (
    item.Field?.some((field) => field.name === "thumb" && field.locked) === true
  );
}

function manuallyChanged(item: Poster, fresh: Poster) {
  return (
    legacy(fresh) ||
    locked(fresh) !== locked(item) ||
    fresh.thumb !== item.thumb
  );
}

type PosterRun = PresentationRun & {
  client: Pick<
    PresentationClient,
    "metadata" | "readPoster" | "uploadPoster" | "variants"
  >;
  assets: AssetStore;
};

export async function reconcilePoster(
  run: PosterRun,
  section: Section,
  entry: LibraryEntry,
): Promise<PosterOutcome> {
  const { signal, client, assets, authorizeWrite } = run;
  const item = await client.metadata(section, entry, signal);
  if (legacy(item)) return "legacyOverlay";
  if (item.thumb === undefined) return "unavailable";
  const key = {
    serverMachineId: section.serverMachineId,
    sectionId: section.sectionId,
    ratingKey: entry.ratingKey,
  };
  const prior = await assets.read(key);
  if (prior === null ? locked(item) : prior.guid !== item.guid) return "manual";

  const bytes = await client.readPoster(item, signal);
  const current = fingerprint(bytes);
  const asset = prior ?? {
    ...key,
    guid: item.guid,
    original: bytes,
    originalHash: current,
    version: 0,
    pendingHash: null,
    appliedHash: null,
  };
  if (fingerprint(asset.original) !== asset.originalHash)
    throw new Error("Media poster backup checksum mismatch");
  if (
    prior !== null &&
    current !== asset.pendingHash &&
    current !== (asset.appliedHash ?? asset.originalHash)
  )
    return "manual";

  // An interrupted upload is recoverable only when Plex serves our exact bytes.
  if (current === asset.pendingHash) {
    if (authorizeWrite !== undefined) {
      await authorizeWrite();
      await assets.confirm(asset, current);
    }
    return "unchanged";
  }
  const media = await client.variants(section, item, signal);
  const rendered = await renderPoster(asset.original, media, item);
  if (rendered === undefined) return "unavailable";
  const expected = fingerprint(rendered);
  if (current === expected) return "unchanged";
  if (authorizeWrite === undefined) return "wouldUpdate";

  await authorizeWrite();
  const reservation = await assets.reserve(asset, expected);
  const fresh = await client.metadata(section, entry, signal);
  if (
    manuallyChanged(item, fresh) ||
    fingerprint(await client.readPoster(fresh, signal)) !== current
  )
    return "manual";
  await authorizeWrite();
  await client.uploadPoster(entry.ratingKey, rendered, signal);
  const after = await client.metadata(section, entry, signal);
  if (fingerprint(await client.readPoster(after, signal)) !== expected)
    throw new IntegrationError("plex", "outcome-unknown");
  await assets.confirm(reservation, expected);
  return "updated";
}
