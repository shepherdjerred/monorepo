import { runPngRenderInWorker } from "#src/html/render-worker-client.ts";
import {
  isRenderWorkerThread,
  type RenderSvgToPngOptions,
} from "#src/html/render-worker-protocol.ts";

export async function svgToPngInThread(
  svg: string,
  options: RenderSvgToPngOptions = {},
): Promise<Buffer> {
  // Lazy load resvg only when needed (server-side only)
  const { Resvg } = await import("@resvg/resvg-js");
  const resvg = new Resvg(svg, {
    dpi: 600,
    shapeRendering: 2,
    textRendering: 2,
    imageRendering: 0,
    fitTo: {
      mode: "original",
    },
    font: {
      loadSystemFonts: false,
    },
  });

  // Automatically crop to bounding box to remove transparent background
  const bbox = resvg.getBBox();
  if (bbox && options.crop !== false) {
    resvg.cropByBBox(bbox);
  }

  const pngData = resvg.render();
  return pngData.asPng();
}

export async function svgToPng(
  svg: string,
  options: RenderSvgToPngOptions = {},
  signal?: AbortSignal,
): Promise<Buffer> {
  signal?.throwIfAborted();
  return isRenderWorkerThread()
    ? await svgToPngInThread(svg, options)
    : await runPngRenderInWorker(
        {
          kind: "svgToPng",
          svg,
          options,
        },
        signal,
      );
}
