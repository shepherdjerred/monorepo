/** Clothes: the garments every NPC skin is built from. */
import { ARMS, LEGS, type Paint, type Rgb, type Skin } from "./canvas.ts";
import { neckline } from "./head.ts";
import { leather, shade } from "./materials.ts";

/** Shirt or tunic on the base layer. `sleeve` is how many arm rows it covers. */
export function shirt(s: Skin, p: Paint, sleeve: number, neck = 1): Skin {
  s.all("body", "base", p);
  for (const arm of ARMS) {
    s.ring([arm, "base"], [0, sleeve], p);
    s.rect([arm, "base", "top"], [0, 0, 4, 4], p);
  }
  if (neck > 0) {
    const flesh = neckline(s);
    s.rect(["body", "base", "front"], [3, 0, 2, neck], flesh);
    if (neck > 1) {
      s.rect(["body", "base", "front"], [2, 0, 4, 1], flesh);
    }
  }
  return s;
}

/** Rolled cuffs on the overlay at arm row `row`. */
export function cuffs(s: Skin, p: Paint | Rgb, row: number, rows = 1): Skin {
  for (const arm of ARMS) {
    s.ring([arm, "over"], [row, row + rows], p);
  }
  return s;
}

export function trousers(s: Skin, p: Paint): Skin {
  for (const leg of LEGS) {
    s.all(leg, "base", p);
  }
  return s;
}

export function boots(s: Skin, color: Rgb, rows: number, cuff?: Rgb): Skin {
  const p = leather(color);
  for (const leg of LEGS) {
    s.ring([leg, "base"], [12 - rows, 12], p);
    s.ring([leg, "base"], [11, 12], shade(color, -0.4));
    s.rect([leg, "base", "bottom"], [0, 0, 4, 4], shade(color, -0.5));
    if (cuff !== undefined) {
      s.ring([leg, "over"], [12 - rows, 13 - rows], leather(cuff));
    }
  }
  return s;
}

export function gloves(s: Skin, color: Rgb, rows: number): Skin {
  for (const arm of ARMS) {
    s.ring([arm, "base"], [12 - rows, 12], leather(color));
    s.rect([arm, "base", "bottom"], [0, 0, 4, 4], leather(color));
    s.ring([arm, "over"], [12 - rows, 13 - rows], shade(color, 0.12));
  }
  return s;
}

export function belt(s: Skin, color: Rgb, buckle: Rgb, row = 10): Skin {
  s.ring(["body", "base"], [row, row + 1], leather(color));
  s.ring(["body", "over"], [row, row + 1], leather(color));
  return s.rect(["body", "over", "front"], [3, row, 2, 1], buckle);
}

/** A pouch on the hip: viewer's left or right. */
export function pouch(
  s: Skin,
  color: Rgb,
  side: "left" | "right" = "right",
): Skin {
  const x = side === "left" ? 0 : 5;
  s.art(["legR", "over", "front"], [0, 0], ["...."], {});
  return s.art(["body", "over", "front"], [x, 9], ["ddd", "clc", "ccc"], {
    c: color,
    d: shade(color, -0.3),
    l: shade(color, 0.25),
  });
}

/** Skirts of a tunic, robe or coat over the legs, `rows` long. */
export function skirt(s: Skin, p: Paint, rows: number, open = false): Skin {
  for (const leg of LEGS) {
    s.ring([leg, "over"], [0, rows], p);
  }
  if (open) {
    s.clear("legR", "front", [3, 0, 1, rows]);
    s.clear("legL", "front", [0, 0, 1, rows]);
  }
  // Nothing between the legs, where the two halves would fight.
  s.clear("legR", "left", [0, 0, 4, 12]);
  return s.clear("legL", "right", [0, 0, 4, 12]);
}

export function apron(
  s: Skin,
  p: Paint,
  ties: Rgb,
  { bib, length }: { bib: boolean; length: number },
): Skin {
  if (bib) {
    s.rect(["body", "over", "front"], [1, 2, 6, 10], p);
    s.art(["body", "over", "front"], [1, 0], ["s....s", "s....s"], { s: ties });
    s.art(["body", "over", "back"], [1, 0], ["s....s", ".s..s.", "..ss.."], {
      s: ties,
    });
  } else {
    s.rect(["body", "over", "front"], [0, 8, 8, 4], p);
  }
  s.ring(["body", "over"], [8, 9], ties);
  s.rect(["body", "over", "back"], [3, 8, 2, 3], shade(ties, 0.15));
  return s.legs("over", "front", [bib ? 1 : 0, 0, bib ? 6 : 8, length], p);
}

/** A coat on the overlay, open down the middle over `gap` columns. */
export function coat(
  s: Skin,
  p: Paint,
  options: { gap?: number; skirt?: number; sleeve?: number; lapel?: Rgb },
): Skin {
  const { gap = 2, skirt: rows = 5, sleeve = 10, lapel } = options;
  s.ring(["body", "over"], [0, 12], p);
  s.rect(["body", "over", "top"], [0, 0, 8, 4], p);
  const x = 4 - gap / 2;
  s.clear("body", "front", [x, 0, gap, 12]);
  for (const arm of ARMS) {
    s.ring([arm, "over"], [0, sleeve], p);
    s.rect([arm, "over", "top"], [0, 0, 4, 4], p);
  }
  if (rows > 0) {
    skirt(s, p, rows, gap > 0);
  }
  if (lapel !== undefined && gap > 0) {
    s.rect(["body", "over", "front"], [x - 1, 0, 1, 12], lapel);
    s.rect(["body", "over", "front"], [x + gap, 0, 1, 12], lapel);
  }
  return s;
}

export function vest(s: Skin, p: Paint, gap = 2): Skin {
  s.ring(["body", "over"], [0, 11], p);
  return s.clear("body", "front", [4 - gap / 2, 0, gap, 11]);
}

export function cloak(
  s: Skin,
  p: Paint,
  options: { rows?: number; clasp?: Rgb; lining?: Rgb },
): Skin {
  const { rows = 8, clasp, lining } = options;
  s.rect(["body", "over", "back"], [0, 0, 8, 12], p);
  s.rect(["body", "over", "top"], [0, 0, 8, 4], p);
  s.ring(["body", "over"], [0, 2], p);
  s.rect(["body", "over", "right"], [0, 0, 2, 12], p);
  s.rect(["body", "over", "left"], [2, 0, 2, 12], p);
  s.legs("over", "back", [0, 0, 8, rows], p);
  for (const arm of ARMS) {
    s.ring([arm, "over"], [0, 3], p);
    s.rect([arm, "over", "top"], [0, 0, 4, 4], p);
  }
  if (lining !== undefined) {
    s.rect(["body", "over", "front"], [0, 2, 1, 10], lining);
    s.rect(["body", "over", "front"], [7, 2, 1, 10], lining);
  }
  if (clasp !== undefined) {
    s.rect(["body", "over", "front"], [3, 1, 2, 1], clasp);
  }
  return s;
}

export function scarf(s: Skin, p: Paint, tail = 4): Skin {
  s.ring(["body", "over"], [0, 2], p);
  return s.rect(["body", "over", "front"], [5, 2, 2, tail], p);
}

export function pauldrons(s: Skin, p: Paint, rows = 3, edge?: Rgb): Skin {
  for (const arm of ARMS) {
    s.rect([arm, "over", "top"], [0, 0, 4, 4], p);
    s.ring([arm, "over"], [0, rows], p);
    if (edge !== undefined) {
      s.ring([arm, "over"], [rows - 1, rows], edge);
    }
  }
  return s;
}

/** A sleeveless front and back panel, as heralds and soldiers wear. */
export function tabard(s: Skin, p: Paint, edge: Rgb, length = 5): Skin {
  for (const face of ["front", "back"] as const) {
    s.rect(["body", "over", face], [1, 0, 6, 12], p);
    s.rect(["body", "over", face], [1, 0, 1, 12], edge);
    s.rect(["body", "over", face], [6, 0, 1, 12], edge);
    s.legs("over", face, [1, 0, 6, length], p);
    s.legs("over", face, [1, length - 1, 6, 1], edge);
  }
  return s;
}

/** The Storm's lightning bolt, 4 wide and 6 tall. */
export const BOLT = ["..bb", ".bb.", "bbbb", ".bb.", "bb..", "b..."];

/** A strap from one shoulder to the other hip, front and back. */
export function strap(
  s: Skin,
  color: Rgb,
  from: "left" | "right" = "left",
): Skin {
  for (let y = 0; y < 9; y++) {
    const x = Math.min(7, Math.floor(y * 0.9));
    const front = from === "left" ? x : 7 - x;
    s.px(
      ["body", "over", "front"],
      [front, y],
      shade(color, y % 2 === 0 ? 0.05 : -0.08),
    );
    s.px(["body", "over", "back"], [7 - front, y], shade(color, -0.1));
  }
  return s;
}

/** A satchel worn at the hip on a strap. */
export function satchel(
  s: Skin,
  color: Rgb,
  side: "left" | "right" = "right",
): Skin {
  strap(s, shade(color, -0.25), side === "right" ? "left" : "right");
  const leg = side === "right" ? "legL" : "legR";
  const art = ["dddd", "cllc", "cbbc", "cccc"];
  return s.art(
    [leg, "over", side === "right" ? "left" : "right"],
    [0, 0],
    art,
    {
      c: color,
      d: shade(color, -0.3),
      l: shade(color, 0.15),
      b: shade(color, -0.45),
    },
  );
}

/** A few deliberate patches sewn onto the front. */
export function patches(s: Skin, a: Rgb, b: Rgb): Skin {
  s.art(["body", "base", "front"], [1, 5], ["pp", "pq"], {
    p: a,
    q: shade(a, -0.25),
  });
  s.art(["body", "base", "back"], [4, 3], ["ppp", "qpp"], {
    p: b,
    q: shade(b, -0.25),
  });
  s.art(["legL", "base", "front"], [0, 4], ["ppp", "ppq"], {
    p: b,
    q: shade(b, -0.25),
  });
  return s.art(["armR", "base", "right"], [1, 5], ["pp", "qp"], {
    p: a,
    q: shade(a, -0.25),
  });
}
