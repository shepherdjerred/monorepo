import { useState } from "react";
import type { MediaItem } from "./row-model.ts";

const GLYPHS: Readonly<Record<MediaItem["kind"], string>> = {
  song: "♪",
  album: "◎",
  artist: "☺",
  library: "▶",
  series: "▶",
  video: "▶",
  live: "●",
  history: "↺",
  link: "↗",
  playlist: "≡",
};

/**
 * The box a card gives each kind of media: Plex titles are 2:3 posters, music art is square, and
 * videos, live events and history entries are 16:9 frames.
 */
const POSTER_BOX: Readonly<
  Record<MediaItem["kind"], { name: string; width: number; height: number }>
> = {
  library: { name: "tall", width: 200, height: 300 },
  series: { name: "tall", width: 200, height: 300 },
  song: { name: "square", width: 200, height: 200 },
  album: { name: "square", width: 200, height: 200 },
  artist: { name: "square", width: 200, height: 200 },
  playlist: { name: "square", width: 200, height: 200 },
  video: { name: "wide", width: 320, height: 180 },
  live: { name: "wide", width: 320, height: 180 },
  history: { name: "wide", width: 320, height: 180 },
  link: { name: "wide", width: 320, height: 180 },
};

function source(item: Pick<MediaItem, "artworkUrl" | "sportsArtwork">): {
  url: string;
  logo: boolean;
} | null {
  if (item.artworkUrl !== undefined)
    return { url: item.artworkUrl, logo: false };
  const sports = item.sportsArtwork;
  if (sports?.thumbnailUrl !== undefined)
    return { url: sports.thumbnailUrl, logo: false };
  const logo = sports?.teams[0]?.logoUrl ?? sports?.league?.logoUrl;
  return logo === undefined ? null : { url: logo, logo: true };
}

/**
 * The picture beside a row or on a card. Decorative (the title is beside it), so its alt text is
 * empty; a missing or broken image falls back to a glyph for the kind of media.
 */
export function Artwork(props: {
  item: Pick<MediaItem, "artworkUrl" | "sportsArtwork" | "kind" | "badge">;
  shape: "thumb" | "poster";
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const picked = source(props.item);
  const box =
    props.shape === "thumb"
      ? { name: "thumb", width: 44, height: 44 }
      : POSTER_BOX[props.item.kind];
  const className = "artwork artwork-" + props.shape + " artwork-" + box.name;
  const badge = props.item.badge;
  if (picked === null || failed === picked.url)
    return badge === undefined ? (
      <span className={className + " artwork-empty"} aria-hidden="true">
        {GLYPHS[props.item.kind]}
      </span>
    ) : (
      <span className={className + " artwork-badged"}>
        <span className="artwork-fill artwork-empty" aria-hidden="true">
          {GLYPHS[props.item.kind]}
        </span>
        <CoverBadge label={badge.label} compact={props.shape === "thumb"} />
      </span>
    );
  const image = (
    <img
      className={
        (badge === undefined ? className : "artwork-fill") +
        (picked.logo ? " artwork-logo" : "")
      }
      src={picked.url}
      alt=""
      width={box.width}
      height={box.height}
      loading="lazy"
      decoding="async"
      onError={() => {
        setFailed(picked.url);
      }}
    />
  );
  return badge === undefined ? (
    image
  ) : (
    <span className={className + " artwork-badged"}>
      {image}
      <CoverBadge label={badge.label} compact={props.shape === "thumb"} />
    </span>
  );
}

/**
 * The corner label on an AI cover's art: a microphone and the imitated voice. A thumbnail has room
 * for the microphone only; the full label is its tooltip. The row's title already says "Cover", so
 * the label adds no information a screen reader would miss.
 */
function CoverBadge(props: { label: string; compact: boolean }) {
  const text = props.label + " cover";
  return (
    <span className="artwork-badge" title={text} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="10" height="10" focusable="false">
        <path
          fill="currentColor"
          d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1Zm-4.5 6.25a.75.75 0 0 1 .75.75 3.75 3.75 0 0 0 7.5 0 .75.75 0 0 1 1.5 0 5.25 5.25 0 0 1-4.5 5.2V14.5h1.75a.75.75 0 0 1 0 1.5h-5a.75.75 0 0 1 0-1.5H7.25v-1.3A5.25 5.25 0 0 1 2.75 8a.75.75 0 0 1 .75-.75Z"
        />
      </svg>
      {!props.compact && <span className="artwork-badge-text">{text}</span>}
    </span>
  );
}
