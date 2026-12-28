import { expect, type Page, type Request } from "@playwright/test";
import type { RouteCase } from "./routes.ts";
import { navigateToRoute } from "./support.ts";

/** Query observers notify on a later task. A rendered panel can trigger a
 * second read or change layout after its fonts and resize observers settle. */
async function stableLayout(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const { document } = globalThis;
    let mutations = 0;
    const observer = new MutationObserver((records) => {
      mutations += records.length;
    });
    observer.observe(document.documentElement, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    try {
      await new Promise<void>((resolve) => {
        globalThis.setTimeout(resolve, 0);
      });
      await document.fonts.ready;
      // Observe two full paints, including post-layout callbacks.
      for (let frame = 0; frame < 3; frame += 1) {
        await new Promise<void>((resolve) => {
          globalThis.requestAnimationFrame(() => {
            resolve();
          });
        });
      }
      return mutations === 0 && document.fonts.status === "loaded";
    } finally {
      observer.disconnect();
    }
  });
}

/** Only the route matrix uses this barrier. Clock-driven checks and later
 * interactions keep their original waits. */
export async function openForAudit(
  page: Page,
  route: RouteCase,
  origin: string,
) {
  const pending = new Set<Request>();
  let starts = 0;
  const start = (request: Request) => {
    starts += 1;
    pending.add(request);
  };
  const finish = (request: Request) => {
    pending.delete(request);
  };
  page.on("request", start);
  page.on("requestfinished", finish);
  page.on("requestfailed", finish);
  try {
    await navigateToRoute(page, route, origin);
    const loading = page.getByRole("status").filter({ hasText: "Loading" });
    await expect
      .poll(
        async () => {
          if (pending.size > 0) return "pending requests";
          const before = starts;
          if (!(await stableLayout(page))) return "changing layout";
          if ((await loading.count()) > 0) return "loading status";
          // A whole request, including a cache hit, can fit between two frames.
          return starts === before ? "ready" : "new request";
        },
        { intervals: [16, 32, 64], timeout: 0 },
      )
      .toBe("ready");
  } finally {
    page.off("request", start);
    page.off("requestfinished", finish);
    page.off("requestfailed", finish);
  }
}
