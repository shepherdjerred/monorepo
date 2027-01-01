/** Faces, hair, beards and everything worn on the head. */
import { ARMS, LEGS, Skin, type Paint, type Rgb } from "./canvas.ts";
import { cloth, hex, mix, plate, shade, strands } from "./materials.ts";

export type Identity = {
  model: "wide" | "slim";
  skin: Rgb;
  eyes: Rgb;
  brow: Rgb;
  /** Rows the brow sits above the eyes; bushy brows are on the overlay. */
  bushy?: boolean;
  age?: "young" | "adult" | "old";
  freckles?: boolean;
  scar?: boolean;
  lips?: Rgb;
};

const WHITE = hex("f3efe6");

/** A bare person: every base pixel painted, with a face. */
export function person(id: Identity): Skin {
  const s = new Skin(id.model);
  const flesh = cloth(id.skin, 0.015);
  for (const part of ["head", "body", ...ARMS, ...LEGS] as const) {
    s.all(part, "base", flesh);
  }
  const shadow = shade(mix(id.skin, hex("8a3a2a"), 0.22), -0.1);
  const front = "front" as const;
  s.art(
    ["head", "base", front],
    [0, 3],
    [".bb..bb.", ".wi..iw.", "...nn...", "..mmmm.."],
    {
      b: id.brow,
      w: WHITE,
      i: id.eyes,
      n: shade(id.skin, 0.1),
      m: shade(id.skin, -0.04),
    },
  );
  s.art(["head", "base", front], [3, 6], ["ll"], { l: id.lips ?? shadow });
  s.art(["head", "base", front], [2, 5], ["s", "."], {
    s: shade(id.skin, -0.06),
  });
  s.art(["head", "base", front], [0, 7], ["cccccccc"], {
    c: shade(id.skin, -0.12),
  });
  // Ears.
  s.rect(["head", "base", "right"], [4, 4, 1, 2], shade(shadow, 0.05));
  s.rect(["head", "base", "left"], [3, 4, 1, 2], shade(shadow, 0.05));
  if (id.age === "old") {
    const line = shade(id.skin, -0.16);
    s.art(["head", "base", front], [0, 5], ["o......o", ".o....o."], {
      o: line,
    });
  }
  if (id.freckles === true) {
    s.art(["head", "base", front], [1, 5], ["f....f"], { f: shadow });
  }
  if (id.scar === true) {
    s.art(["head", "base", front], [6, 2], ["x", "x", ".", "x"], {
      x: mix(id.skin, hex("f0b0a0"), 0.6),
    });
  }
  if (id.bushy === true) {
    s.art(["head", "over", front], [0, 3], [".bbb.bbb"], { b: id.brow });
    s.clear("head", front, [4, 3, 1, 1]);
  }
  // Knuckles.
  for (const arm of ARMS) {
    s.ring([arm, "base"], [11, 12], shade(id.skin, -0.14));
  }
  return s;
}

export type HairStyle =
  | "crop"
  | "short"
  | "bun"
  | "long"
  | "braid"
  | "curls"
  | "fringe";

export function hair(s: Skin, color: Rgb, style: HairStyle): Skin {
  const p = strands(color);
  const over = strands(shade(color, 0.05));
  s.rect(["head", "base", "top"], [0, 0, 8, 8], p);
  s.ring(["head", "base"], [0, 1], p);
  const back = style === "crop" ? 4 : style === "short" ? 6 : 7;
  s.rect(["head", "base", "back"], [0, 0, 8, back], p);
  const sideRows = style === "crop" ? 3 : 4;
  s.rect(["head", "base", "right"], [0, 0, 8, sideRows], p);
  s.rect(["head", "base", "left"], [0, 0, 8, sideRows], p);
  s.rect(["head", "base", "right"], [0, 0, 4, back], p);
  s.rect(["head", "base", "left"], [4, 0, 4, back], p);
  if (style === "crop") {
    return s;
  }
  // Parting and temples.
  s.art(["head", "base", "front"], [0, 1], ["hhhh.hhh", "hh.....h"], {
    h: shade(color, -0.1),
  });
  s.rect(["head", "over", "top"], [0, 0, 8, 8], over);
  s.ring(["head", "over"], [0, 1], over);
  s.rect(["head", "over", "back"], [0, 0, 8, back - 1], over);
  if (style === "short") {
    s.art(["head", "over", "front"], [0, 1], ["hhh....h"], { h: color });
    return s;
  }
  s.rect(["head", "over", "right"], [0, 0, 7, 3], over);
  s.rect(["head", "over", "left"], [1, 0, 7, 3], over);
  if (style === "fringe") {
    s.rect(["head", "over", "front"], [0, 0, 8, 2], over);
    s.art(["head", "over", "front"], [0, 2], ["h..h...h"], { h: color });
  }
  if (style === "bun") {
    // A flat, darker coil low on the head, ringed so it never reads as a face.
    s.rect(["head", "base", "back"], [0, 0, 8, 8], p);
    s.clear("head", "back", [0, 0, 8, 8]);
    s.art(["head", "over", "back"], [2, 3], [".dd.", "dccd", "dccd", ".dd."], {
      c: shade(color, -0.12),
      d: shade(color, -0.3),
    });
  }
  if (style === "curls") {
    s.ring(["head", "over"], [0, 2], (at) =>
      (at.ring + at.y) % 3 === 0 ? shade(color, 0.22) : over(at),
    );
    s.art(["head", "over", "front"], [0, 2], ["h......h", "h......h"], {
      h: color,
    });
    s.rect(["head", "over", "right"], [0, 0, 8, 6], over);
    s.rect(["head", "over", "left"], [0, 0, 8, 6], over);
  }
  if (style === "long" || style === "braid") {
    s.rect(["head", "base", "right"], [0, 0, 6, 8], p);
    s.rect(["head", "base", "left"], [2, 0, 6, 8], p);
    s.rect(["head", "base", "back"], [0, 0, 8, 8], p);
    s.rect(["head", "over", "back"], [0, 0, 8, 8], over);
    s.art(
      ["head", "over", "front"],
      [0, 1],
      ["hhh..hhh", "h......h", "h......h"],
      { h: color },
    );
  }
  if (style === "long") {
    s.rect(["head", "over", "right"], [0, 0, 8, 8], over);
    s.rect(["head", "over", "left"], [0, 0, 8, 8], over);
    s.rect(["body", "over", "back"], [1, 0, 6, 4], over);
  }
  return s;
}

/** A braid over one shoulder; drawn after clothes so it lies on top. */
export function braid(s: Skin, color: Rgb, tie: Rgb): Skin {
  const c = shade(color, 0.12);
  const d = shade(color, -0.2);
  return s.art(
    ["body", "over", "front"],
    [1, 0],
    ["cd", "dc", "cd", "dc", "cd", "tt", "c."],
    { c, d, t: tie },
  );
}

export function beard(
  s: Skin,
  color: Rgb,
  size: "stubble" | "moustache" | "short" | "full" | "huge",
): Skin {
  const c = color;
  const d = shade(color, -0.18);
  const l = shade(color, 0.16);
  const key = { c, d, l };
  if (size === "stubble") {
    const skinTint = d;
    return s.art(["head", "base", "front"], [0, 6], ["d.d..d.d", ".d.dd.d."], {
      d: skinTint,
    });
  }
  s.art(["head", "base", "front"], [0, 5], ["........", "..cccc.."], key);
  if (size === "moustache") {
    return s.art(
      ["head", "over", "front"],
      [0, 5],
      ["........", ".dccccd."],
      key,
    );
  }
  s.art(
    ["head", "base", "front"],
    [0, 5],
    ["c......c", "cccddccc", "cdccccdc"],
    key,
  );
  s.rect(["head", "base", "right"], [5, 4, 3, 4], strands(c));
  s.rect(["head", "base", "left"], [0, 4, 3, 4], strands(c));
  if (size === "short") {
    return s;
  }
  s.art(
    ["head", "over", "front"],
    [0, 5],
    ["c......c", "clcddclc", "cclcclcc"],
    key,
  );
  s.rect(["head", "over", "right"], [6, 5, 2, 3], strands(c));
  s.rect(["head", "over", "left"], [0, 5, 2, 3], strands(c));
  if (size === "full") {
    return s.art(["body", "over", "front"], [1, 0], [".clclc", "..lc.."], key);
  }
  return s.art(
    ["body", "over", "front"],
    [0, 0],
    [
      ".clcclc.",
      ".lclccl.",
      ".clccdc.",
      "..lclc..",
      "..cldc..",
      "...lc...",
      "...cd...",
    ],
    key,
  );
}

/** The chin's own colour, sampled so a neckline matches the face. */
export function neckline(s: Skin): Rgb {
  const at = (15 * 64 + 8 + 1) * 4;
  return [s.pixels[at] ?? 0, s.pixels[at + 1] ?? 0, s.pixels[at + 2] ?? 0];
}

export function hood(s: Skin, p: Paint, edge?: Rgb): Skin {
  for (const face of ["top", "right", "left", "back"] as const) {
    s.rect(["head", "over", face], [0, 0, 8, 8], p);
  }
  s.rect(["head", "over", "front"], [0, 0, 8, 2], p);
  s.rect(["head", "over", "front"], [0, 0, 1, 8], p);
  s.rect(["head", "over", "front"], [7, 0, 1, 8], p);
  if (edge !== undefined) {
    s.art(["head", "over", "front"], [1, 1], ["eeeeee"], { e: edge });
    s.rect(["head", "over", "front"], [0, 1, 1, 7], edge);
    s.rect(["head", "over", "front"], [7, 1, 1, 7], edge);
  }
  // The hood shades the brow.
  s.rect(["head", "base", "front"], [1, 2, 6, 1], (at) =>
    shade(neckline(s), -0.2 - (at.x % 2) * 0.02),
  );
  s.ring(["body", "over"], [0, 1], p);
  return s;
}

/** A hat: crown, a contrasting band, and a brim one row deep. */
export function hat(s: Skin, p: Paint, band: Rgb, brim: Rgb): Skin {
  const rows = 3;
  s.rect(["head", "over", "top"], [0, 0, 8, 8], p);
  s.ring(["head", "over"], [0, rows], p);
  s.ring(["head", "over"], [rows - 2, rows - 1], band);
  s.ring(["head", "over"], [rows - 1, rows], brim);
  return s;
}

export function kerchief(s: Skin, p: Paint, knot: Rgb): Skin {
  s.rect(["head", "over", "top"], [0, 0, 8, 8], p);
  s.ring(["head", "over"], [0, 2], p);
  s.rect(["head", "over", "back"], [0, 0, 8, 5], p);
  s.rect(["head", "over", "right"], [0, 0, 5, 3], p);
  s.rect(["head", "over", "left"], [3, 0, 5, 3], p);
  return s.art(["head", "over", "back"], [2, 5], ["kkkk", ".kk."], { k: knot });
}

export function helmet(
  s: Skin,
  steel: Rgb,
  options: { nasal?: boolean; crest?: Rgb; cheeks?: boolean; rim?: Rgb },
): Skin {
  const p = plate(steel);
  s.rect(["head", "over", "top"], [0, 0, 8, 8], p);
  s.ring(["head", "over"], [0, 3], p);
  s.ring(["head", "over"], [2, 3], options.rim ?? shade(steel, -0.3));
  s.rect(["head", "over", "back"], [0, 0, 8, 6], p);
  if (options.cheeks === true) {
    s.rect(["head", "over", "right"], [3, 3, 5, 4], p);
    s.rect(["head", "over", "left"], [0, 3, 5, 4], p);
    s.rect(["head", "over", "front"], [0, 3, 1, 4], shade(steel, -0.1));
    s.rect(["head", "over", "front"], [7, 3, 1, 4], shade(steel, -0.1));
  }
  if (options.nasal === true) {
    s.rect(["head", "over", "front"], [3, 2, 2, 3], shade(steel, 0.1));
  }
  if (options.crest !== undefined) {
    s.rect(["head", "over", "top"], [3, 0, 2, 8], options.crest);
    s.rect(["head", "over", "back"], [3, 0, 2, 5], options.crest);
  }
  return s;
}

export function goggles(s: Skin, frame: Rgb, lens: Rgb, row = 1): Skin {
  s.ring(["head", "over"], [row, row + 1], shade(frame, -0.45));
  return s.art(
    ["head", "over", "front"],
    [0, row],
    [".fllffllf".slice(1, 9), ".ff..ff."],
    { f: frame, l: lens },
  );
}

export function spectacles(s: Skin, frame: Rgb): Skin {
  return s.art(["head", "over", "front"], [0, 4], ["f..ff..f", ".ff..ff."], {
    f: frame,
  });
}

/** Re-lays a full beard over a collar or cloak put on after it. */
export function beardOver(s: Skin, color: Rgb): Skin {
  return s.art(["body", "over", "front"], [1, 0], [".clclc", "..lc.."], {
    c: color,
    l: shade(color, 0.16),
  });
}
