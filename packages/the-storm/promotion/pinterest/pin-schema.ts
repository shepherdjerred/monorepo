import { z } from "zod";

export const PIN_WIDTH = 1000;
export const PIN_HEIGHT = 1500;
export const CONTACT_SHEET_WIDTH = 1668;
export const CONTACT_SHEET_HEIGHT = 1120;

export const SERVER_CONNECTION = {
  javaHost: "ts-mc.net",
  bedrockHost: "mc.ts-mc.net",
  bedrockPort: "19132",
} as const;

export const PALETTES = {
  cream: {
    bg: "#F6F2DF",
    ink: "#3A4B3D",
    badge: "#E6EAD4",
    stroke: "#DBDEC8",
  },
  sage: {
    bg: "#E9F0E4",
    ink: "#344A3D",
    badge: "#DCE7D5",
    stroke: "#D1DCCD",
  },
  lilac: {
    bg: "#F0EDF6",
    ink: "#4A4059",
    badge: "#E3DEEE",
    stroke: "#DCD5E6",
  },
  peach: {
    bg: "#F8ECE2",
    ink: "#584538",
    badge: "#EFDCCE",
    stroke: "#E6D8CC",
  },
  oat: {
    bg: "#F1EBDD",
    ink: "#50483A",
    badge: "#E4DDCC",
    stroke: "#DCD5C5",
  },
  blue: {
    bg: "#EAF1F5",
    ink: "#3D5260",
    badge: "#DAE6EE",
    stroke: "#D1DDE5",
  },
} as const;

export type PaletteName = keyof typeof PALETTES;
export type Palette = (typeof PALETTES)[PaletteName];

export const PHOTO_SOURCES = {
  windmill: {
    path: "../../../storm-theme/assets/brand/windmill.png",
    mime: "image/png",
    width: 1920,
    height: 1017,
  },
  town: {
    path: "../../../storm-theme/assets/brand/spawn-town.png",
    mime: "image/png",
    width: 1920,
    height: 1017,
  },
  house: {
    path: "../../../storm-forum/assets/history/attachment-135.jpg",
    mime: "image/jpeg",
    width: 1920,
    height: 1017,
  },
  bakery: {
    path: "../../../storm-forum/assets/history/attachment-128.png",
    mime: "image/png",
    width: 1920,
    height: 1017,
  },
  tower: {
    path: "../../../storm-forum/assets/history/attachment-127.png",
    mime: "image/png",
    width: 1920,
    height: 1017,
  },
} as const;

export type PhotoName = keyof typeof PHOTO_SOURCES;

const CropRectSchema = z.tuple([
  z.number().nonnegative(),
  z.number().nonnegative(),
  z.number().positive(),
  z.number().positive(),
]);

const PhotoSlotSchema = z
  .object({
    photo: z.enum(["windmill", "town", "house", "bakery", "tower"]),
    /** Source crop rectangle `[x, y, width, height]` inside the 1920x1017 screenshot. Omit for default center cover. */
    crop: CropRectSchema.optional(),
  })
  .strict();

export type PhotoSlot = z.infer<typeof PhotoSlotSchema>;

const TextLineSchema = z
  .object({
    text: z.string().min(1),
    size: z.number().positive(),
    variant: z.enum(["display", "serif-italic", "subtitle"]),
    marginTop: z.number().optional(),
  })
  .strict();

export type TextLine = z.infer<typeof TextLineSchema>;

const BadgeSingleLayoutSchema = z
  .object({
    kind: z.literal("badge-single"),
    badge: z.string().min(1),
    lines: z.array(TextLineSchema).min(1),
    photo: PhotoSlotSchema,
  })
  .strict();

const BadgeSplitLayoutSchema = z
  .object({
    kind: z.literal("badge-split"),
    badge: z.string().min(1),
    lines: z.array(TextLineSchema).min(1),
    photos: z.tuple([PhotoSlotSchema, PhotoSlotSchema]),
  })
  .strict();

const PhotoTopLayoutSchema = z
  .object({
    kind: z.literal("photo-top"),
    kicker: z.string().min(1),
    lines: z.array(TextLineSchema).min(1),
    photo: PhotoSlotSchema,
  })
  .strict();

export const PinSpecSchema = z
  .object({
    id: z.string().regex(/^\d{2}$/),
    file: z.string().endsWith(".png"),
    label: z.string().min(1),
    palette: z.enum(["cream", "sage", "lilac", "peach", "oat", "blue"]),
    layout: z.discriminatedUnion("kind", [
      BadgeSingleLayoutSchema,
      BadgeSplitLayoutSchema,
      PhotoTopLayoutSchema,
    ]),
  })
  .strict();

export type PinSpec = z.infer<typeof PinSpecSchema>;
