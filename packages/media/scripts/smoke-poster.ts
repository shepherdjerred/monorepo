import sharp from "sharp";
import { renderPoster } from "#automation/plex-presentation/overlay.ts";

const original = await sharp({
  create: { width: 400, height: 600, channels: 3, background: "#12121A" },
})
  .jpeg()
  .toBuffer();
const poster = await renderPoster(
  original,
  [{ videoResolution: "4k", audioCodec: "eac3" }],
  {
    type: "movie",
    guid: "fixture",
    ratingKey: "1",
  },
);
if (poster === undefined) throw new Error("Media poster renderer failed");
const { channels } = await sharp(poster).stats();
if (!channels.every((channel) => channel.max > 220))
  throw new Error(
    "Media poster renderer requires visible text and a usable font",
  );
