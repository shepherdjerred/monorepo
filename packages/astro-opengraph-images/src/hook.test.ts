import type { AstroIntegrationLogger } from "astro";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { expect, test } from "vitest";
import {
  buildDoneHook,
  forEachWithConcurrency,
  RENDER_CONCURRENCY,
} from "./hook.ts";
import { createConsoleLogger } from "astro/logger/console";
import { astroOpenGraphImages } from "./integration.ts";
import type {
  FilterFunction,
  IntegrationOptions,
  PathFilterFunction,
  RenderFunction,
} from "./types.ts";

function createTestLogger(): AstroIntegrationLogger {
  return createConsoleLogger({ level: "silent" }).forkIntegrationLogger("test");
}

test("an async path filter skips a page before reading its output", async () => {
  const outputDir = await createTempDir();
  let pathFilterCalls = 0;
  let filterCalls = 0;
  let renderCalls = 0;

  const pathFilter: PathFilterFunction = async ({ pathname }) => {
    pathFilterCalls += 1;
    await Promise.resolve();
    return pathname !== "/excluded/";
  };
  const filter: FilterFunction = ({ pathname }) => {
    filterCalls += 1;
    return pathname !== "/excluded/";
  };
  const render: RenderFunction = () => {
    renderCalls += 1;
    return null;
  };
  const integration = astroOpenGraphImages({
    options: { fonts: testOptions.fonts },
    render,
    filter,
    pathFilter,
  });
  const hook = integration.hooks["astro:build:done"];

  if (hook === undefined) {
    throw new Error("Expected astro:build:done hook");
  }

  try {
    await expect(
      hook({
        pages: [{ pathname: "/excluded/" }],
        dir: pathToFileURL(`${outputDir}/`),
        assets: new Map(),
        logger: createTestLogger(),
      }),
    ).resolves.toBeUndefined();
  } finally {
    await rm(outputDir, { force: true, recursive: true });
  }

  expect(pathFilterCalls).toBe(1);
  expect(filterCalls).toBe(0);
  expect(renderCalls).toBe(0);
});

test("a path-filtered-in page still requires Open Graph metadata", async () => {
  const outputDir = await createOutputDir("accepted", "<html></html>");
  let filterCalls = 0;
  const pathFilter = alwaysPathFilter;
  const filter: FilterFunction = () => {
    filterCalls += 1;
    return true;
  };
  const render = emptyRender;

  try {
    await expect(
      buildDoneHook({
        pages: [{ pathname: "/accepted/" }],
        dir: pathToFileURL(`${outputDir}/`),
        assets: new Map(),
        logger: createTestLogger(),
        options: testOptions,
        render,
        filter,
        pathFilter,
      }),
    ).rejects.toThrow("Missing required meta tags");
  } finally {
    await rm(outputDir, { force: true, recursive: true });
  }

  expect(filterCalls).toBe(0);
});

test("an accepted page with Open Graph metadata renders an image", async () => {
  const outputDir = await createOutputDir(
    "rendered",
    `<!doctype html>
      <html>
        <head>
          <meta property="og:title" content="Rendered page" />
          <meta property="og:url" content="http://example.com/rendered/" />
          <meta property="og:type" content="website" />
          <meta property="og:image" content="http://example.com/rendered/index.png" />
        </head>
      </html>`,
  );
  let filterCalls = 0;
  let renderCalls = 0;
  const pathFilter = alwaysPathFilter;
  const filter: FilterFunction = ({ pathname }) => {
    filterCalls += 1;
    return pathname === "/rendered/";
  };
  const render: RenderFunction = () => {
    renderCalls += 1;
    return createElement("div");
  };

  try {
    await expect(
      buildDoneHook({
        pages: [{ pathname: "/rendered/" }],
        dir: pathToFileURL(`${outputDir}/`),
        assets: new Map(),
        logger: createTestLogger(),
        options: testOptions,
        render,
        filter,
        pathFilter,
      }),
    ).resolves.toBeUndefined();
    await access(path.join(outputDir, "rendered", "index.png"));
  } finally {
    await rm(outputDir, { force: true, recursive: true });
  }

  expect(filterCalls).toBe(1);
  expect(renderCalls).toBe(1);
});

test("metadata rendering decodes entities and matches the full document PNG", async () => {
  const html = renderedPageHtml("card")
    .replace("Rendered page", "A &amp; B")
    .replace(
      "</head>",
      '<meta property="og:description" content="Scout &amp; friends"></head>',
    );
  const dir = await createOutputDir("card", html);
  const entry = {
    pages: [{ pathname: "/card/" }],
    dir: pathToFileURL(`${dir}/`),
    assets: new Map<string, URL[]>(),
    logger: createTestLogger(),
  };
  const file = path.join(dir, "card", "index.png");
  try {
    await buildDoneHook({
      ...entry,
      options: testOptions,
      render: ({ document, title }) => {
        expect(document.head.querySelector("meta")).not.toBeNull();
        return createElement("div", null, title);
      },
    });
    const expected = await readFile(file);
    await rm(file);
    const { hooks } = astroOpenGraphImages({
      options: testOptions,
      renderMetadata: (details) => {
        expect(details.title).toBe("A & B");
        expect(details.description).toBe("Scout & friends");
        expect(details).not.toHaveProperty("document");
        return createElement("div", null, details.title);
      },
    });
    const hook = hooks["astro:build:done"];
    if (hook === undefined) throw new Error("Missing render hook");
    await hook(entry);
    expect(await readFile(file)).toEqual(expected);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("a reused metadata PNG still requires the correct destination", async () => {
  const dir = await createOutputDir("card");
  const file = path.join(dir, "card", "index.png");
  let draws = 0;
  let visits = 0;
  let rendered: Uint8Array | undefined;
  const build = () =>
    buildDoneHook({
      pages: [{ pathname: "/card/" }],
      dir: pathToFileURL(`${dir}/`),
      assets: new Map<string, URL[]>(),
      logger: createTestLogger(),
      options: testOptions,
      renderMetadata: ({ title }) => createElement("div", null, title),
      renderPng: async ({ title }, draw, options) => {
        visits++;
        expect(title).toBe("Rendered page");
        expect(options).toBe(testOptions);
        if (rendered === undefined) {
          draws++;
          rendered = await draw();
        }
        return rendered;
      },
    });
  try {
    await build();
    const original = await readFile(file);
    await rm(file);
    await build();
    expect(await readFile(file)).toEqual(original);
    expect(draws).toBe(1);
    await rm(file);
    await writeFile(
      path.join(dir, "card", "index.html"),
      renderedPageHtml("other"),
    );
    await expect(build()).rejects.toThrow("does not match the generated image");
    expect(visits).toBe(2);
    await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test.each([
  ["<html></html>", "Missing required meta tags"],
  [renderedPageHtml("different"), "does not match the generated image"],
])(
  "metadata rendering rejects invalid Open Graph markup %#",
  async (html, message) => {
    const dir = await createOutputDir("card", html);
    try {
      await expect(
        buildDoneHook({
          pages: [{ pathname: "/card/" }],
          dir: pathToFileURL(`${dir}/`),
          assets: new Map(),
          logger: createTestLogger(),
          options: testOptions,
          renderMetadata: () => createElement("div"),
        }),
      ).rejects.toThrow(message);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  },
);

test("the metadata-aware filter can skip a valid page", async () => {
  const outputDir = await createOutputDir(
    "metadata-skipped",
    renderedPageHtml("metadata-skipped"),
  );
  let filterCalls = 0;
  let renderCalls = 0;
  const pathFilter = alwaysPathFilter;
  const filter: FilterFunction = ({ title }) => {
    filterCalls += 1;
    expect(title).toBe("Rendered page");
    return false;
  };
  const render: RenderFunction = () => {
    renderCalls += 1;
    return createElement("div");
  };

  try {
    await expect(
      buildDoneHook({
        pages: [{ pathname: "/metadata-skipped/" }],
        dir: pathToFileURL(`${outputDir}/`),
        assets: new Map(),
        logger: createTestLogger(),
        options: testOptions,
        render,
        filter,
        pathFilter,
      }),
    ).resolves.toBeUndefined();
    await expect(
      access(path.join(outputDir, "metadata-skipped", "index.png")),
    ).rejects.toThrow();
  } finally {
    await rm(outputDir, { force: true, recursive: true });
  }

  expect(filterCalls).toBe(1);
  expect(renderCalls).toBe(0);
});

test("forEachWithConcurrency runs every item once with bounded fan-out", async () => {
  const items = Array.from({ length: 10 }, (_, index) => index);
  const seen: number[] = [];
  let active = 0;
  let maxActive = 0;

  await forEachWithConcurrency(items, 3, async (item) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    seen.push(item);
    active -= 1;
  });

  expect(seen.toSorted((a, b) => a - b)).toEqual(items);
  expect(maxActive).toBe(3);
});

test("forEachWithConcurrency rejects with a task failure", async () => {
  await expect(
    forEachWithConcurrency([1, 2, 3], 2, (item) =>
      item === 2
        ? Promise.reject(new Error("page 2 failed"))
        : Promise.resolve(),
    ),
  ).rejects.toThrow("page 2 failed");
});

test("forEachWithConcurrency accepts an empty list", async () => {
  await expect(
    forEachWithConcurrency([], 4, () => Promise.reject(new Error("unused"))),
  ).resolves.toBeUndefined();
});

// Rendering every page at once held one jsdom document and Satori/Resvg
// buffers per page in memory together and ran the Scout site build (1,900
// pages) out of a 4 GiB heap (INC-142).
test("the build hook renders a large site with bounded concurrency", async () => {
  const pageCount = RENDER_CONCURRENCY * 3;
  const pages = Array.from({ length: pageCount }, (_, index) => ({
    pathname: `/page-${String(index)}/`,
  }));
  const outputDir = await createTempDir();
  for (const { pathname } of pages) {
    const name = pathname.slice(1, -1);
    await mkdir(path.join(outputDir, name), { recursive: true });
    await writeFile(
      path.join(outputDir, name, "index.html"),
      renderedPageHtml(name),
    );
  }
  let active = 0;
  let maxActive = 0;
  const render: RenderFunction = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return createElement("div");
  };

  try {
    await buildDoneHook({
      pages,
      dir: pathToFileURL(`${outputDir}/`),
      assets: new Map(),
      logger: createTestLogger(),
      options: testOptions,
      render,
      filter: undefined,
      pathFilter: undefined,
    });
    for (const { pathname } of pages) {
      await access(path.join(outputDir, pathname, "index.png"));
    }
  } finally {
    await rm(outputDir, { force: true, recursive: true });
  }

  expect(maxActive).toBeGreaterThan(1);
  expect(maxActive).toBeLessThanOrEqual(RENDER_CONCURRENCY);
});

const testOptions: IntegrationOptions = {
  width: 1200,
  height: 630,
  verbose: false,
  fonts: [
    {
      data: await readFile(
        path.join(
          import.meta.dirname,
          "../node_modules/@fontsource/roboto/files/roboto-latin-400-normal.woff",
        ),
      ),
      name: "Roboto",
      weight: 400,
    },
  ],
};

const alwaysPathFilter: PathFilterFunction = () => true;
const emptyRender: RenderFunction = () => null;

async function createOutputDir(
  page: string,
  html = renderedPageHtml(page),
): Promise<string> {
  const outputDir = await createTempDir();
  await mkdir(path.join(outputDir, page), { recursive: true });
  await writeFile(path.join(outputDir, page, "index.html"), html);
  return outputDir;
}

async function createTempDir(): Promise<string> {
  return await mkdtemp(path.join(tmpdir(), "astro-opengraph-images-"));
}

function renderedPageHtml(page: string): string {
  return `<!doctype html>
    <html>
      <head>
        <meta property="og:title" content="Rendered page" />
        <meta property="og:url" content="http://example.com/${page}/" />
        <meta property="og:type" content="website" />
        <meta property="og:image" content="http://example.com/${page}/index.png" />
      </head>
    </html>`;
}
