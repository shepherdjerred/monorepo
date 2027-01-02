import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { scoutThemes } from "#src/generated/tokens.ts";
import { artTone } from "./art-svg.tsx";
import {
  crowd,
  friends,
  lastTen,
  places,
  rarelyPlaying,
  server,
} from "./art.fixtures.ts";
import { CompassStar } from "./compass-star.tsx";
import { contourPath, sampleLand } from "./contour-lines.ts";
import { arcPath, pointAt, seededRandom, share } from "./geometry.ts";
import { keepWithYou } from "./people.ts";
import {
  GamesRing,
  MOST_RINGS,
  PeopleRings,
  ProgressRing,
  TimeRing,
  drawnPart,
  type ArtPerson,
} from "./rings.tsx";
import { ContourMap, placePeaks } from "./land.tsx";
import { QuietRings, SkyOverLand, StarTrails, peopleTrails } from "./sky.tsx";

const orbit = { x: 0, y: 0, r: 100 };
const count = (markup: string, part: string) => markup.split(part).length - 1;
const you = (markup: string) => count(markup, "scout-art-line--you");
const ticks = (elapsed: number, total: number) =>
  count(
    renderToStaticMarkup(<TimeRing elapsed={elapsed} total={total} />),
    'stroke-linecap="butt"',
  );

describe("geometry", () => {
  test("draws nothing, a part, more than half and a whole circle", () => {
    expect(arcPath(orbit, 0, 0)).toBe("");
    expect(arcPath(orbit, 0, 0.25)).toBe("M0 -100A100 100 0 0 1 100 0");
    expect(arcPath(orbit, 0, 0.75)).toBe("M0 -100A100 100 0 1 1 -100 0");
    expect(arcPath(orbit, 0, 1)).toBe(
      "M0 -100A100 100 0 1 1 0 100A100 100 0 1 1 0 -100Z",
    );
  });

  test("holds a share between nothing and everything, and refuses NaN", () => {
    expect(share(3, 10)).toBe(0.3);
    expect(share(14, 10)).toBe(1);
    expect(share(-12, 10)).toBe(0);
    expect(share(0, 0)).toBe(0);
    expect(() => share(Number.NaN, 10)).toThrow(RangeError);
  });

  test("repeats a seed and separates two", () => {
    const first = seededRandom("a");
    const again = seededRandom("a");
    const other = seededRandom("b");
    const values = [first(), first(), first()];
    expect([again(), again(), again()]).toEqual(values);
    expect(other()).not.toBe(values[0]);
    for (const value of values) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  test("joins a contour around one rise into one closed line", () => {
    const land = sampleLand([{ x: 200, y: 200, height: 1, spread: 90 }], {
      width: 400,
      height: 400,
    });
    const path = contourPath(land, 0.5);
    expect(count(path, "M")).toBe(1);
    expect(path.endsWith("Z")).toBe(true);
    expect(contourPath(land, 9)).toBe("");
  });
});

describe("rings", () => {
  test("an almost finished ring keeps a gap, and a finished one has none", () => {
    const nearly = drawnPart(172 / 173, orbit, 8);
    expect((1 - nearly) * 2 * Math.PI * orbit.r).toBeGreaterThan(8);
    expect(drawnPart(1, orbit, 8)).toBe(1);
    expect(drawnPart(0.5, orbit, 8)).toBe(0.5);
  });

  test("nothing yet draws only the groove", () => {
    const empty = renderToStaticMarkup(
      <ProgressRing value={0} total={10} you />,
    );
    expect(count(empty, "scout-art-line--you")).toBe(0);
    expect(renderToStaticMarkup(<ProgressRing value={0} total={0} you />)).toBe(
      empty,
    );
  });

  test("ten games are ten parts, and forty are one smooth ring", () => {
    const ten = renderToStaticMarkup(<GamesRing results={lastTen} you />);
    expect(count(ten, "scout-art-line--you")).toBe(7);
    const forty = renderToStaticMarkup(
      <GamesRing results={Array.from({ length: 40 }, () => "win")} you />,
    );
    expect(count(forty, "scout-art-line--you")).toBe(1);
  });

  test("a long ring leaves unplayed games out of the share won", () => {
    const played = Array.from({ length: 13 }, () => "win" as const);
    const open = Array.from({ length: 13 }, () => "open" as const);
    expect(
      renderToStaticMarkup(<GamesRing results={[...played, ...open]} />),
    ).toBe(renderToStaticMarkup(<GamesRing results={played} />));
  });

  test("marks one tick a day, and never more than fit", () => {
    // One path for days gone, one for days left.
    expect(ticks(22, 31)).toBe(2);
    expect(ticks(0, 31)).toBe(1);
    expect(ticks(31, 31)).toBe(1);
    expect(ticks(0, 0)).toBe(0);
    const year = renderToStaticMarkup(<TimeRing elapsed={0} total={365} />);
    expect(year.length).toBeLessThan(5000);
  });
});

describe("people", () => {
  test("keeps you when the list is cut, and leaves the input alone", () => {
    const people = crowd(60);
    const before = [...people];
    const kept = keepWithYou(people, MOST_RINGS);
    expect(kept).toHaveLength(MOST_RINGS);
    expect(kept.filter((person) => person.you === true)).toHaveLength(1);
    expect(people).toEqual(before);
  });

  test("only your ring is highlighted, from nobody to many", () => {
    expect(you(renderToStaticMarkup(<PeopleRings people={[]} />))).toBe(0);
    expect(you(renderToStaticMarkup(<PeopleRings people={server} />))).toBe(1);
    expect(you(renderToStaticMarkup(<PeopleRings people={crowd(60)} />))).toBe(
      1,
    );
  });

  test("a small group can be drawn with room for more", () => {
    const one = [{ id: "northstar", value: 1, you: true }];
    const alone = renderToStaticMarkup(<PeopleRings people={one} />);
    const roomy = renderToStaticMarkup(<PeopleRings people={one} places={5} />);
    expect(count(roomy, "<path")).toBe(count(alone, "<path") + 4);
    expect(you(roomy)).toBe(1);
  });

  test("trails grow with games and belong to who played them", () => {
    const trails = peopleTrails(friends, "side");
    const of = (id: string) =>
      trails.filter((trail) => trail.id.startsWith(id)).length;
    expect(of("riverquartz")).toBe(5);
    expect(of("vesper")).toBe(1);
    expect(trails.filter((trail) => trail.you)).toHaveLength(of("northstar"));
    expect(peopleTrails([], "side")).toEqual([]);
    expect(peopleTrails([{ id: "a", value: 0, you: true }], "side")).toEqual(
      [],
    );
    expect(peopleTrails(crowd(400), "side").length).toBeLessThanOrEqual(24 * 5);
  });

  test.each(["side", "centre"] as const)(
    "a ring in the middle never hides your trail, %s",
    (layout) => {
      const ring = <GamesRing results={lastTen} size="fill" />;
      const sky = (value: number, others: readonly ArtPerson[]) =>
        renderToStaticMarkup(
          <StarTrails
            layout={layout}
            centre={ring}
            people={[...others, { id: "reader", value, you: true }]}
          />,
        );
      const rest = rarelyPlaying.filter((person) => person.you !== true);
      const others = crowd(60).map(({ id, value }) => ({ id, value }));
      for (const value of [0.01, 1, 40, 100]) {
        expect(you(sky(value, rest))).toBe(Math.ceil(value / 20));
        expect(you(sky(value, others))).toBeGreaterThan(0);
      }
    },
  );

  // Half a panel's height, and from the hub to the near edge of the narrowest
  // one: 23% of 44rem beside words, half of 22rem around the centre.
  test.each([
    ["side", 161],
    ["centre", 176],
  ] as const)(
    "your first trail by a ring fits a small panel, %s",
    (layout, x) => {
      const [first] = peopleTrails(rarelyPlaying, layout, true);
      if (first === undefined) throw new Error("no trail");
      expect(first.you).toBe(true);
      const steps = Array.from({ length: 21 }, (_, index) => index / 20);
      const inside = steps
        .map((step) =>
          pointAt(first.orbit, first.from + (first.to - first.from) * step),
        )
        .filter((point) => Math.abs(point.x) < x && Math.abs(point.y) < 170);
      expect(inside.length).toBeGreaterThan(steps.length / 2);
    },
  );

  test("a crest rises past the highlighted line, and places draw as before without it", () => {
    const plain = [
      { id: "scout", value: 3, found: true },
      { id: "east", value: 3 },
    ];
    const flat = plain.map((place) => ({ ...place, crest: false }));
    const [, ordinary] = placePeaks(plain, "side");
    expect(ordinary?.height).toBeCloseTo(0.68);
    expect(renderToStaticMarkup(<ContourMap places={flat} />)).toBe(
      renderToStaticMarkup(<ContourMap places={plain} />),
    );
    const crested = [
      { id: "scout", value: 3, found: true },
      { id: "east", value: 3, crest: true },
    ];
    const [, east] = placePeaks(crested, "side");
    expect(east?.height).toBe(0.95);
    expect(east?.found).toBe(false);
  });

  test("only a found place rises past the highlighted line", () => {
    const peaks = placePeaks(places, "side");
    expect(peaks[0]?.id).toBe("ahri");
    expect(peaks.filter((peak) => peak.height > 0.85)).toHaveLength(1);
    expect(placePeaks([{ id: "a", value: 0 }], "side")).toHaveLength(1);
  });
});

const everyPiece = [
  <ProgressRing key="progress" value={3} total={10} you />,
  <TimeRing key="time" elapsed={22} total={31} />,
  <GamesRing key="games" results={lastTen} />,
  <PeopleRings key="people" people={server} />,
  <CompassStar key="star" working />,
  <StarTrails key="trails" people={crowd(400)} wins={3} />,
  <SkyOverLand key="sky" people={friends} />,
  <ContourMap key="contours" places={places} />,
  <ContourMap key="nothing" layout="centre" />,
  <QuietRings key="quiet" />,
];

describe("every piece", () => {
  test.each(everyPiece.map((piece) => [String(piece.key), piece] as const))(
    "%s is the same twice, small, hidden and wordless",
    (_, piece) => {
      const markup = renderToStaticMarkup(piece);
      expect(renderToStaticMarkup(piece)).toBe(markup);
      expect(markup).not.toMatch(/NaN|undefined|Infinity|<text|#[0-9a-f]{3}/u);
      expect(markup).toContain('aria-hidden="true"');
      expect(markup.length).toBeLessThan(40_000);
    },
  );

  test("a label makes a picture, and an empty one is a mistake", () => {
    const named = renderToStaticMarkup(
      <ProgressRing value={16} total={24} label="16 of 24 games won" />,
    );
    expect(named).toContain('role="img"');
    expect(named).toContain('aria-label="16 of 24 games won"');
    expect(named).not.toContain("aria-hidden");
    expect(() =>
      renderToStaticMarkup(<ProgressRing value={1} total={2} label=" " />),
    ).toThrow(/empty label/u);
  });
});

function channels(hex: string): readonly number[] {
  return [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
}

function luminance(color: readonly number[]): number {
  const [red = 0, green = 0, blue = 0] = color.map((channel) => {
    const part = channel / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** A colour drawn at an opacity over a ground. */
function mix(color: string, ground: string, opacity: number) {
  const under = channels(ground);
  return channels(color).map(
    (channel, index) => channel * opacity + (under[index] ?? 0) * (1 - opacity),
  );
}

function ratio(a: readonly number[], b: readonly number[]): number {
  const light = Math.max(luminance(a), luminance(b));
  const dark = Math.min(luminance(a), luminance(b));
  return (light + 0.05) / (dark + 0.05);
}

/** Contrast of a colour drawn at an opacity over a ground, with that ground. */
function contrast(color: string, ground: string, opacity = 1): number {
  return ratio(mix(color, ground, opacity), channels(ground));
}

describe.each(Object.entries(scoutThemes))("contrast in %s", (_, theme) => {
  const { canvas, primary, surface, text } = theme.colors;

  test.each([surface, canvas])(
    "marks a reader needs keep 3:1 on %s",
    (ground) => {
      expect(contrast(primary, ground)).toBeGreaterThanOrEqual(3);
      expect(contrast(text, ground, artTone.other)).toBeGreaterThanOrEqual(3);
      expect(contrast(text, ground, artTone.least)).toBeGreaterThanOrEqual(3);
    },
  );

  test("words keep 4.5:1 where the fade begins under them", async () => {
    const artCss = await Bun.file(
      new URL("../../styles/art.css", import.meta.url),
    ).text();
    const [, before, after] =
      /words\) - (\d+)%[^+]+words\) \+ (\d+)%/u.exec(artCss) ?? [];
    const fade = Number(before) / (Number(before) + Number(after));
    for (const line of [
      mix(primary, surface, fade),
      mix(text, surface, fade),
    ]) {
      expect(ratio(channels(text), line)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
