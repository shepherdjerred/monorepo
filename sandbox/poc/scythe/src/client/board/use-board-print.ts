import { useQuery } from "@tanstack/react-query";
import { useAssets } from "#client/app/asset-context.tsx";
import {
  paintBoard,
  PRINT_GLYPHS,
  type PrintGlyph,
  type PrintImages,
} from "#client/board/board-print.ts";

import { PIECE_KINDS, type PieceImages } from "#client/board/piece-faces.ts";

async function loadPrintImage(url: string, name: string) {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch (error) {
    throw new Error(`Could not load the printed ${name} board art`, {
      cause: error,
    });
  }
  return image;
}

function legacyKey(glyph: PrintGlyph) {
  switch (glyph) {
    case "factory":
    case "lake":
    case "encounter":
      return `icons/${glyph}`;
    case "tunnel":
      return null;
    case "farm":
    case "forest":
    case "mountain":
    case "tundra":
    case "village":
      return `terrain/${glyph}`;
  }
}
let simple: ReturnType<typeof paintBoard> | undefined;
function plainInk() {
  simple ??= paintBoard({});
  return simple;
}
export function useBoardPrintQuery() {
  const { manifest, getAssetUrl } = useAssets();
  return useQuery({
    queryKey: ["scythe", "board-print", manifest],
    staleTime: Infinity,
    queryFn: async () => {
      if (manifest.mode === "procedural") return plainInk();
      const images: PrintImages = {};
      const pieces: PieceImages = {};
      await Promise.all([
        ...PIECE_KINDS.map(async (kind) => {
          const url = getAssetUrl(`icons/${kind}`);
          if (url !== null) pieces[kind] = await loadPrintImage(url, kind);
        }),
        ...PRINT_GLYPHS.map(async (glyph) => {
          const legacy = legacyKey(glyph),
            printed = getAssetUrl(`board_print/${glyph}`);
          const url = printed ?? (legacy === null ? null : getAssetUrl(legacy));
          if (url === null) return;
          const image = await loadPrintImage(url, glyph);
          images[glyph] = {
            image,
            cropped:
              printed === null && legacy?.startsWith("terrain/") === true,
          };
        }),
      ]);
      return paintBoard(images, pieces);
    },
  });
}
export function useBoardPrint() {
  return useBoardPrintQuery().data ?? plainInk();
}
