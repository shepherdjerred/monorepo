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

export const FRIENDLY_PINS: readonly PinSpec[] = PinSpecSchema.array().parse([
  {
    id: "01",
    file: "01-come-play.png",
    label: "come play minecraft",
    palette: "cream",
    layout: {
      kind: "badge-single",
      badge: "minecraft smp",
      lines: [
        { text: "come play", size: 114, variant: "display", marginTop: 14 },
        { text: "minecraft", size: 114, variant: "display", marginTop: -8 },
        { text: "with us.", size: 112, variant: "serif-italic", marginTop: -6 },
      ],
      photo: { photo: "windmill", crop: [0, 20, 1920, 978] },
    },
  },
  {
    id: "02",
    file: "02-build-and-hang-out.png",
    label: "build, explore, hang out",
    palette: "sage",
    layout: {
      kind: "badge-single",
      badge: "simple minecraft smp",
      lines: [
        {
          text: "build. explore.",
          size: 103,
          variant: "display",
          marginTop: 34,
        },
        { text: "hang out.", size: 114, variant: "display", marginTop: -2 },
        {
          text: "come play with us.",
          size: 56,
          variant: "serif-italic",
          marginTop: 14,
        },
      ],
      photo: { photo: "town", crop: [360, 80, 1500, 764] },
    },
  },
  {
    id: "03",
    file: "03-simple-smp.png",
    label: "a simple smp",
    palette: "lilac",
    layout: {
      kind: "badge-split",
      badge: "minecraft survival",
      lines: [
        {
          text: "a simple smp.",
          size: 104,
          variant: "display",
          marginTop: 34,
        },
        {
          text: "come hang out.",
          size: 92,
          variant: "serif-italic",
          marginTop: 12,
        },
        {
          text: "minecraft · java + bedrock",
          size: 36,
          variant: "subtitle",
          marginTop: 16,
        },
      ],
      photos: [
        { photo: "windmill", crop: [470, 0, 944, 1017] },
        { photo: "town", crop: [950, 0, 944, 1017] },
      ],
    },
  },
  {
    id: "04",
    file: "04-bring-a-friend.png",
    label: "bring a friend",
    palette: "peach",
    layout: {
      kind: "badge-single",
      badge: "minecraft smp",
      lines: [
        {
          text: "bring a friend.",
          size: 104,
          variant: "display",
          marginTop: 34,
        },
        {
          text: "come play!",
          size: 110,
          variant: "serif-italic",
          marginTop: 6,
        },
        {
          text: "a simple minecraft smp",
          size: 36,
          variant: "subtitle",
          marginTop: 12,
        },
      ],
      photo: { photo: "town", crop: [360, 65, 1500, 764] },
    },
  },
  {
    id: "05",
    file: "05-build-in-mind.png",
    label: "got a build in mind?",
    palette: "cream",
    layout: {
      kind: "badge-single",
      badge: "simple minecraft smp",
      lines: [
        { text: "got a build", size: 112, variant: "display", marginTop: 28 },
        {
          text: "in mind?",
          size: 116,
          variant: "serif-italic",
          marginTop: 0,
        },
        {
          text: "come make it with us.",
          size: 43,
          variant: "subtitle",
          marginTop: 8,
        },
      ],
      photo: { photo: "house", crop: [0, 20, 1920, 978] },
    },
  },
  {
    id: "06",
    file: "06-playing-solo.png",
    label: "playing solo?",
    palette: "peach",
    layout: {
      kind: "photo-top",
      kicker: "simple minecraft smp",
      lines: [
        {
          text: "playing solo?",
          size: 110,
          variant: "display",
          marginTop: 26,
        },
        {
          text: "come join us.",
          size: 108,
          variant: "serif-italic",
          marginTop: 22,
        },
      ],
      photo: { photo: "town", crop: [360, 70, 1500, 774] },
    },
  },
  {
    id: "07",
    file: "07-one-more-block.png",
    label: "one more block?",
    palette: "oat",
    layout: {
      kind: "badge-single",
      badge: "minecraft smp",
      lines: [
        { text: "one more", size: 116, variant: "display", marginTop: 26 },
        { text: "block?", size: 120, variant: "serif-italic", marginTop: -2 },
        {
          text: "come play with us.",
          size: 43,
          variant: "subtitle",
          marginTop: 8,
        },
      ],
      photo: { photo: "bakery", crop: [150, 0, 1700, 866] },
    },
  },
  {
    id: "08",
    file: "08-time-for-minecraft.png",
    label: "time for minecraft?",
    palette: "blue",
    layout: {
      kind: "badge-single",
      badge: "minecraft survival",
      lines: [
        { text: "time for", size: 116, variant: "display", marginTop: 28 },
        {
          text: "minecraft?",
          size: 108,
          variant: "serif-italic",
          marginTop: 6,
        },
        {
          text: "come play with us.",
          size: 43,
          variant: "subtitle",
          marginTop: 12,
        },
      ],
      photo: { photo: "tower", crop: [0, 20, 1920, 978] },
    },
  },
  {
    id: "09",
    file: "09-lets-play-survival.png",
    label: "let’s play survival",
    palette: "sage",
    layout: {
      kind: "photo-top",
      kicker: "minecraft · java + bedrock",
      lines: [
        { text: "let’s play", size: 116, variant: "display", marginTop: 30 },
        {
          text: "some survival.",
          size: 103,
          variant: "serif-italic",
          marginTop: 22,
        },
      ],
      photo: { photo: "house", crop: [0, 18, 1920, 991] },
    },
  },
  {
    id: "10",
    file: "10-java-and-bedrock.png",
    label: "java + bedrock together",
    palette: "lilac",
    layout: {
      kind: "badge-split",
      badge: "minecraft smp",
      lines: [
        {
          text: "java + bedrock.",
          size: 99,
          variant: "display",
          marginTop: 34,
        },
        {
          text: "let’s play.",
          size: 110,
          variant: "serif-italic",
          marginTop: 4,
        },
        {
          text: "come hang out with us.",
          size: 41,
          variant: "subtitle",
          marginTop: 10,
        },
      ],
      photos: [
        { photo: "tower", crop: [650, 0, 944, 1017] },
        { photo: "house", crop: [670, 0, 944, 1017] },
      ],
    },
  },
]);
