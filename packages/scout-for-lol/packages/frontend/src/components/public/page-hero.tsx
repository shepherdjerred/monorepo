import { ArtStage, ContourMap } from "@scout-for-lol/design-system/art";

/** Scout's own place on the map, a crest at the foot, and a low rise. */
const PLACES = [
  { id: "scout", value: 3, found: true },
  { id: "east", value: 3, crest: true },
  { id: "south", value: 2 },
];

export function PageHero({ title }: { title: string }) {
  return (
    <ArtStage
      aria-labelledby="page-title"
      className="page-hero"
      art={<ContourMap places={PLACES} />}
    >
      <h1 id="page-title" className="page-hero__title">
        {title}
      </h1>
    </ArtStage>
  );
}
