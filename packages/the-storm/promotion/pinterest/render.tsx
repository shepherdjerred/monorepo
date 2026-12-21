import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori, { type Font } from "satori";
import { ContactSheet, type ContactSheetItem } from "./contact-sheet.tsx";
import { FRIENDLY_PINS } from "./friendly-pins.ts";
import { PinCard, type LoadedPhotos } from "./pin-card.tsx";
import {
  CONTACT_SHEET_HEIGHT,
  CONTACT_SHEET_WIDTH,
  PHOTO_SOURCES,
  PIN_HEIGHT,
  PIN_WIDTH,
  type PhotoName,
  type PinSpec,
} from "./pin-schema.ts";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const PINTEREST_TITLE_LIMIT = 100;
const PINTEREST_DESCRIPTION_LIMIT = 800;

export const FRIENDLY_OUTPUT_DIR = path.resolve(
  import.meta.dir,
  "../images/pinterest/2026-10-20/friendly",
);

let cachedFonts: Promise<readonly Font[]> | undefined;
let cachedPhotos: Promise<LoadedPhotos> | undefined;

async function loadResolvedFont(resolvedUrl: string): Promise<ArrayBuffer> {
  const bytes = await readFile(new URL(resolvedUrl));
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
}

async function loadFontList(): Promise<readonly Font[]> {
  const [outfitRegular, outfitBold, loraItalic] = await Promise.all([
    loadResolvedFont(
      import.meta
        .resolve("@fontsource/outfit/files/outfit-latin-400-normal.woff"),
    ),
    loadResolvedFont(
      import.meta
        .resolve("@fontsource/outfit/files/outfit-latin-700-normal.woff"),
    ),
    loadResolvedFont(
      import.meta.resolve("@fontsource/lora/files/lora-latin-400-italic.woff"),
    ),
  ]);
  return [
    { name: "Outfit", data: outfitRegular, weight: 400, style: "normal" },
    { name: "Outfit", data: outfitBold, weight: 700, style: "normal" },
    { name: "Lora", data: loraItalic, weight: 400, style: "italic" },
  ];
}

export function loadFonts(): Promise<readonly Font[]> {
  cachedFonts ??= loadFontList();
  return cachedFonts;
}

async function loadPhotoDataUrl(name: PhotoName): Promise<string> {
  const source = PHOTO_SOURCES[name];
  const fileUrl = new URL(source.path, import.meta.url);
  const bytes = await readFile(fileUrl);
  return `data:${source.mime};base64,${bytes.toString("base64")}`;
}

async function loadPhotoMap(): Promise<LoadedPhotos> {
  const [windmill, town, house, bakery, tower] = await Promise.all([
    loadPhotoDataUrl("windmill"),
    loadPhotoDataUrl("town"),
    loadPhotoDataUrl("house"),
    loadPhotoDataUrl("bakery"),
    loadPhotoDataUrl("tower"),
  ]);
  return { windmill, town, house, bakery, tower };
}

export function loadPhotos(): Promise<LoadedPhotos> {
  cachedPhotos ??= loadPhotoMap();
  return cachedPhotos;
}

export async function renderPin(spec: PinSpec): Promise<Uint8Array> {
  const [fonts, photos] = await Promise.all([loadFonts(), loadPhotos()]);
  const svg = await satori(<PinCard spec={spec} photos={photos} />, {
    width: PIN_WIDTH,
    height: PIN_HEIGHT,
    fonts: [...fonts],
  });
  const raster = new Resvg(svg, {
    font: { loadSystemFonts: false },
  }).render();
  if (raster.width !== PIN_WIDTH || raster.height !== PIN_HEIGHT) {
    throw new Error(
      `Expected ${String(PIN_WIDTH)}x${String(PIN_HEIGHT)} for ${spec.file}, got ${String(raster.width)}x${String(raster.height)}`,
    );
  }
  const png = raster.asPng();
  if (png.byteLength >= MAX_UPLOAD_BYTES) {
    throw new Error(
      `${spec.file} exceeds Pinterest 20 MB upload limit (${String(png.byteLength)} bytes)`,
    );
  }
  return png;
}

export async function renderContactSheet(
  renderedPins: readonly { spec: PinSpec; png: Uint8Array }[],
): Promise<Uint8Array> {
  const fonts = await loadFonts();
  const items: ContactSheetItem[] = renderedPins.map(({ spec, png }) => ({
    id: spec.id,
    label: spec.label,
    dataUrl: `data:image/png;base64,${Buffer.from(png).toString("base64")}`,
  }));
  const svg = await satori(<ContactSheet items={items} />, {
    width: CONTACT_SHEET_WIDTH,
    height: CONTACT_SHEET_HEIGHT,
    fonts: [...fonts],
  });
  const raster = new Resvg(svg, {
    font: { loadSystemFonts: false },
  }).render();
  if (
    raster.width !== CONTACT_SHEET_WIDTH ||
    raster.height !== CONTACT_SHEET_HEIGHT
  ) {
    throw new Error(
      `Expected ${String(CONTACT_SHEET_WIDTH)}x${String(CONTACT_SHEET_HEIGHT)} contact sheet, got ${String(raster.width)}x${String(raster.height)}`,
    );
  }
  return raster.asPng();
}

export type RenderedFriendlySet = {
  readonly files: ReadonlyMap<string, Uint8Array>;
};

export async function renderFriendlySet(
  pins: readonly PinSpec[] = FRIENDLY_PINS,
): Promise<RenderedFriendlySet> {
  const renderedPins = await Promise.all(
    pins.map(async (spec) => ({ spec, png: await renderPin(spec) })),
  );
  const preview = await renderContactSheet(renderedPins);
  const files = new Map<string, Uint8Array>();
  for (const { spec, png } of renderedPins) {
    files.set(spec.file, png);
  }
  files.set("preview.png", preview);
  return { files };
}

export async function validateFriendlyCopy(
  copyPath = path.join(FRIENDLY_OUTPUT_DIR, "copy.md"),
): Promise<{ titleCount: number; descriptionCount: number }> {
  const copy = await Bun.file(copyPath).text();
  const titles = [...copy.matchAll(/\*\*Pin title:\*\* (.+)/g)].map(
    (match) => match[1] ?? "",
  );
  const descriptions = [...copy.matchAll(/\*\*Description:\*\* (.+)/g)].map(
    (match) => match[1] ?? "",
  );
  if (
    titles.length !== FRIENDLY_PINS.length ||
    descriptions.length !== FRIENDLY_PINS.length
  ) {
    throw new Error(
      `copy.md has ${String(titles.length)} titles and ${String(descriptions.length)} descriptions; expected ${String(FRIENDLY_PINS.length)}`,
    );
  }
  for (const title of titles) {
    if (title.length > PINTEREST_TITLE_LIMIT) {
      throw new Error(
        `Pin title exceeds ${String(PINTEREST_TITLE_LIMIT)} chars: ${title}`,
      );
    }
  }
  for (const description of descriptions) {
    if (description.length > PINTEREST_DESCRIPTION_LIMIT) {
      throw new Error(
        `Pin description exceeds ${String(PINTEREST_DESCRIPTION_LIMIT)} chars: ${description}`,
      );
    }
  }
  return {
    titleCount: titles.length,
    descriptionCount: descriptions.length,
  };
}

async function main(): Promise<void> {
  const check = Bun.argv.includes("--check");
  const { files } = await renderFriendlySet();
  await validateFriendlyCopy();

  if (check) {
    const stale: string[] = [];
    for (const [name, expected] of files) {
      const target = Bun.file(path.join(FRIENDLY_OUTPUT_DIR, name));
      if (!(await target.exists())) {
        stale.push(`${name} (missing)`);
        continue;
      }
      const actual = Buffer.from(await target.bytes());
      if (!actual.equals(Buffer.from(expected))) {
        stale.push(name);
      }
    }
    if (stale.length > 0) {
      throw new Error(
        `Friendly Pinterest pins are stale (${stale.join(", ")}); run bun run pinterest:render`,
      );
    }
    process.stdout.write(
      `Friendly Pinterest pins verified (${String(files.size)} PNGs).\n`,
    );
    return;
  }

  await mkdir(FRIENDLY_OUTPUT_DIR, { recursive: true });
  for (const [name, bytes] of files) {
    await Bun.write(path.join(FRIENDLY_OUTPUT_DIR, name), bytes);
  }
  process.stdout.write(
    `Rendered ${String(files.size)} friendly Pinterest PNGs to ${FRIENDLY_OUTPUT_DIR}.\n`,
  );
}

if (import.meta.main) {
  await main();
}
