import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { z } from "zod";

import { createClientRegistry } from "#client/modules.ts";

export const PHONE = { width: 375, height: 812 };
export const DESKTOP = { width: 1280, height: 720 };

const e2eRegistry = createClientRegistry(false);

/**
 * Links rendered in the sidebar, from the module registry. The e2e server
 * configures no Experiments upstream, so the Experiments module is not mounted.
 */
export const NAV_LINK_COUNT = e2eRegistry.navGroups.reduce(
  (sum, group) => sum + group.items.length,
  0,
);

/** All pages listed in the command palette's Pages group (including secondary routes). */
export const PALETTE_PAGE_COUNT = e2eRegistry.nav.length;

export async function gotoLoadedPage(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator("main h1")).toBeVisible();
  await expect(
    page.locator(`main:not(.kit-page) [data-kind="loading"]`),
  ).toHaveCount(0);
}

export async function expectPagesFitViewport(
  page: Page,
  viewport: { readonly width: number; readonly height: number },
  paths: readonly string[],
): Promise<void> {
  await page.setViewportSize(viewport);
  for (const path of paths) {
    await gotoLoadedPage(page, path);
    const overflow = await horizontalOverflow(page);
    expect(overflow.document, path).toBeLessThanOrEqual(0);
    expect(overflow.main, path).toBeLessThanOrEqual(0);
  }
}

/**
 * How far the page scrolls sideways, and how far the page's own `<main>`
 * overflows its box. The content column is a size container, and a browser
 * may keep a container's overflow out of the document's scrollable area, so
 * the document width alone would not notice content cut off inside it.
 */
export async function horizontalOverflow(page: Page) {
  return page.evaluate(() => {
    const main = globalThis.document.querySelector("main");
    return {
      document:
        globalThis.document.documentElement.scrollWidth - globalThis.innerWidth,
      main: main === null ? 0 : main.scrollWidth - main.clientWidth,
    };
  });
}

export async function violations(target: Page | AxeBuilder) {
  const builder =
    target instanceof AxeBuilder ? target : new AxeBuilder({ page: target });
  const results = await builder
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return results.violations.map((violation) => ({
    id: violation.id,
    nodes: violation.nodes.map((node) => node.target.join(" ")),
  }));
}

/**
 * One figure of a `FigureStrip`: its cell, found by the label in its term.
 * The cell carries `data-sev` when the figure needs attention.
 */
export function figure(strip: Locator, label: string | RegExp): Locator {
  return strip.getByRole("term").filter({ hasText: label }).locator("..");
}

export type TrpcCallInfo = {
  readonly procedure: string;
  readonly input: unknown;
};

const TrpcResultEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }),
});
const BatchInputMapSchema = z.record(z.string(), z.unknown());

function unwrapTrpcResult(entry: unknown): unknown {
  const parsed = TrpcResultEnvelopeSchema.safeParse(entry);
  return parsed.success ? parsed.data.result.data : undefined;
}

/** Parses the procedure names and inputs carried by a tRPC HTTP GET request. */
export function parseTrpcRequestCalls(rawUrl: string): readonly TrpcCallInfo[] {
  const url = new URL(rawUrl);
  if (!url.pathname.startsWith("/trpc/")) return [];
  const procedures = url.pathname.slice("/trpc/".length).split(",");
  const isBatch = url.searchParams.get("batch") === "1";
  const rawInput = url.searchParams.get("input");
  const parsedInput: unknown =
    rawInput === null ? undefined : JSON.parse(rawInput);
  const batchInputs = isBatch
    ? BatchInputMapSchema.safeParse(parsedInput).data
    : undefined;
  return procedures.map((procedure, index) => ({
    procedure,
    input: batchInputs === undefined ? parsedInput : batchInputs[String(index)],
  }));
}

/**
 * Intercepts one procedure in single or batched `/trpc/*` requests while
 * letting sibling batched procedures pass through untouched.
 */
export async function routeTrpcProcedure(
  page: Page,
  procedure: string,
  handler: (params: {
    readonly input: unknown;
    readonly fetchUpstream: () => Promise<unknown>;
  }) => unknown,
  matchInput?: (input: unknown) => boolean,
): Promise<void> {
  await page.route("**/trpc/**", async (route: Route) => {
    const url = new URL(route.request().url());
    const calls = parseTrpcRequestCalls(url.href);
    const matchingIndexes = calls.flatMap((call, index) =>
      call.procedure === procedure &&
      (matchInput === undefined || matchInput(call.input))
        ? [index]
        : [],
    );
    if (matchingIndexes.length === 0) {
      await route.fallback();
      return;
    }

    const isBatch = url.searchParams.get("batch") === "1";
    const matchSet = new Set(matchingIndexes);
    const hasSiblings = calls.length > matchingIndexes.length;

    let fetchedBatch: unknown[] | undefined;
    let fetchedSingle: unknown;
    let fetched = false;

    const loadUpstream = async (): Promise<void> => {
      if (fetched) return;
      const response = await route.fetch();
      const body: unknown = await response.json();
      if (isBatch && Array.isArray(body)) {
        fetchedBatch = body;
      } else {
        fetchedSingle = body;
      }
      fetched = true;
    };

    if (hasSiblings) {
      await loadUpstream();
    }

    if (!isBatch) {
      const data = await handler({
        input: calls[0]?.input,
        fetchUpstream: async () => {
          await loadUpstream();
          return unwrapTrpcResult(fetchedSingle);
        },
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ result: { data } }),
      });
      return;
    }

    const out: unknown[] = [];
    for (const [index, call] of calls.entries()) {
      if (!matchSet.has(index)) {
        out.push(fetchedBatch?.[index]);
        continue;
      }
      const data = await handler({
        input: call.input,
        fetchUpstream: async () => {
          await loadUpstream();
          return unwrapTrpcResult(fetchedBatch?.[index]);
        },
      });
      out.push({ result: { data } });
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(out),
    });
  });
}
