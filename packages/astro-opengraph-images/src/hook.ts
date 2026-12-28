import type {
  AstroBuildDoneHookInput,
  IntegrationOptions,
  Page,
  PageDetails,
  PageRenderer,
  PathFilterFunction,
} from "./types.ts";
import type { ReactNode } from "react";
import * as fs from "node:fs/promises";
import type { AstroIntegrationLogger } from "astro";
import { extract, sanitizeHtml } from "./extract.ts";
import { getFilePath } from "./util.ts";
import { fileURLToPath } from "node:url";
import * as jsdom from "jsdom";
import path from "node:path";

/**
 * How many pages are read, parsed, and rendered at once. Each in-flight page
 * holds a parsed jsdom document, a Satori layout, and a Resvg pixmap, so an
 * unbounded fan-out grows the heap linearly with the page count: 1,900 Scout
 * pages at once peaked at 4 GiB of V8 heap and 12 GB RSS. Resvg can rasterize
 * off the event loop while Satori lays out the next card. Keep that overlap
 * inside the same page limit.
 */
export const RENDER_CONCURRENCY = 8;

export async function buildDoneHook(
  input: AstroBuildDoneHookInput &
    PageRenderer & {
      base?: string;
      options: IntegrationOptions;
      pathFilter?: PathFilterFunction | undefined;
    },
) {
  const { logger, pages, options, dir, base = "/", pathFilter } = input;
  logger.info("Generating Open Graph images");
  await forEachWithConcurrency(pages, RENDER_CONCURRENCY, (page) =>
    handlePage({
      page,
      options,
      renderer: input,
      dir,
      base,
      logger,
      pathFilter,
    }),
  );
}

/**
 * Runs `task` over `items` with at most `limit` tasks in flight. Rejects with
 * the first failure, as `Promise.all` does.
 */
export async function forEachWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  // Every worker pulls from one shared iterator, so each item runs once.
  const queue = items.values();
  const worker = async (): Promise<void> => {
    for (const item of queue) {
      await task(item);
    }
  };
  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, worker));
}

type HandlePageInput = {
  page: Page;
  options: IntegrationOptions;
  renderer: PageRenderer;
  dir: URL;
  base: string;
  logger: AstroIntegrationLogger;
  pathFilter: PathFilterFunction | undefined;
};

async function handlePage(input: HandlePageInput) {
  const { page, options, renderer, dir, logger, pathFilter } = input;
  if (pathFilter) {
    const shouldRender = await pathFilter(page);

    if (!shouldRender) {
      if (options.verbose) {
        logger.info(`Skipping page ${page.pathname}.`);
      }
      return;
    }
  }

  // gets the absolute path to the HTML file. E.g. /home/user/project/dist/blog/index.html
  // fileURLToPath() converts the URL to a file path. Without it, the path would start with a leading slash on Windows
  // systems, resulting in an invalid path.
  const htmlFile = await getFilePath({
    dir: fileURLToPath(dir),
    page: page.pathname,
  });

  const html = sanitizeHtml(await fs.readFile(htmlFile, "utf8"));
  if (renderer.renderMetadata !== undefined) {
    const details = extract(jsdom.JSDOM.fragment(html));
    const node = await renderer.renderMetadata(details);
    await writeImage(input, htmlFile, details, node);
    return;
  }

  const { window } = new jsdom.JSDOM(html);
  try {
    const details = extract(window.document);
    const renderInput = { ...page, ...details, dir, document: window.document };
    const { filter } = renderer;
    if (filter && !(await filter(renderInput))) {
      if (options.verbose) logger.info(`Skipping page ${page.pathname}.`);
      return;
    }
    const node = await renderer.render(renderInput);
    await writeImage(input, htmlFile, details, node);
  } finally {
    window.close();
  }
}

async function drawPng(reactNode: ReactNode, options: IntegrationOptions) {
  const [{ renderAsync }, { default: satori }] = await Promise.all([
    import("@resvg/resvg-js"),
    import("satori"),
  ]);
  const svg = await satori(reactNode, options);
  const image = await renderAsync(svg, {
    font: {
      loadSystemFonts: false,
    },
    fitTo: {
      mode: "width",
      value: options.width,
    },
  });

  return image.asPng();
}

async function writeImage(
  { options, dir, base, logger, renderer }: HandlePageInput,
  htmlFile: string,
  pageDetails: PageDetails,
  reactNode: ReactNode,
) {
  const pngFile = htmlFile.replace(/\.html$/, ".png");

  // get the relative filesystem path to the PNG file from the output directory. E.g. blog/index.png
  // path.relative() returns the relative path from the first argument to the second argument.
  const relativePngFile = path
    .relative(fileURLToPath(dir), pngFile)
    .replaceAll("\\", "/");

  // convert the image path to a URL, decode URL-encoded characters, and remove the leading slash
  const imageUrl = decodeURIComponent(
    new URL(pageDetails.image).pathname.slice(1),
  );
  const basePrefix = decodeURIComponent(base).replaceAll(/^\/+|\/+$/g, "");
  const expectedImageUrl = basePrefix
    ? `${basePrefix}/${relativePngFile}`
    : relativePngFile;

  // check that the og:image property matches the sitePath
  if (imageUrl !== expectedImageUrl) {
    throw new Error(
      `The og:image property in ${htmlFile} (${imageUrl}) does not match the generated image (${expectedImageUrl}).`,
    );
  }

  const draw = () => drawPng(reactNode, options);
  const png =
    renderer.renderPng === undefined
      ? await draw()
      : await renderer.renderPng(pageDetails, draw, options);
  await fs.writeFile(pngFile, png);

  if (options.verbose) {
    logger.info(`Generated ${relativePngFile} for ${htmlFile}.`);
  }
}
