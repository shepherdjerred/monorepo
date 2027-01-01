import { afterEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { renderAnnotatedScreenshot } from "#capture/canvas-renderer.ts";
import { DEFAULT_SETTINGS, type TraceBundle } from "#domain/schemas.ts";
import type {
  OverlayOpenPayload,
  SubmitFeedbackRequest,
} from "#shared/messages.ts";
import { FeedbackOverlay } from "./feedback-overlay.tsx";
import { OVERLAY_CSS } from "./styles.ts";

function makeCheckerboardPngDataUrl(width = 240, height = 160): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("2D context missing");
  for (let y = 0; y < height; y += 8) {
    for (let x = 0; x < width; x += 8) {
      ctx.fillStyle = (x / 8 + y / 8) % 2 === 0 ? "#111827" : "#f9fafb";
      ctx.fillRect(x, y, 8, 8);
    }
  }
  return canvas.toDataURL("image/png");
}

const sampleTrace: TraceBundle = {
  version: 1,
  capturedAt: "2026-12-31T20:00:00.000Z",
  page: {
    url: "https://ts-mc.net/map",
    title: "The Storm Map",
    viewport: { width: 1280, height: 800 },
    devicePixelRatio: 1,
    scroll: { x: 0, y: 0 },
    userAgent: "Chromium",
    colorScheme: "light",
    timezone: "UTC",
    capturedAt: "2026-12-31T20:00:00.000Z",
    clickedElement: {
      selector: "#legend-btn",
      tagName: "button",
      textSnippet: "Legend",
    },
  },
  console: [
    {
      timestamp: "2026-12-31T20:00:00.000Z",
      level: "error",
      message: "Map tile failed to load",
    },
  ],
  network: [
    {
      id: "wr-1",
      timestamp: "2026-12-31T20:00:00.000Z",
      url: "https://ts-mc.net/api/tile.png",
      method: "GET",
      statusCode: 503,
      type: "image",
      durationMs: 210,
      failed: true,
      source: "webRequest",
    },
  ],
};

let activeHost: HTMLElement | null = null;
let activeRoot: Root | null = null;

afterEach(() => {
  activeRoot?.unmount();
  activeRoot = null;
  activeHost?.remove();
  activeHost = null;
});

function mountInShadow(
  payload: OverlayOpenPayload,
  onSubmit: (req: SubmitFeedbackRequest) => Promise<{
    ok: true;
    submission: {
      identifier: string;
      title: string;
      pageUrl: string;
      issueUrl: string;
      projectSlug: string | null;
      createdAt: string;
      mode: OverlayOpenPayload["mode"];
    };
  }>,
): { shadow: ShadowRoot; host: HTMLElement } {
  const host = document.createElement("browser-feedback-host");
  const shadow = host.attachShadow({ mode: "open", delegatesFocus: true });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(OVERLAY_CSS);
  shadow.adoptedStyleSheets = [sheet];
  const container = document.createElement("div");
  shadow.append(container);
  document.body.append(host);
  const root = createRoot(container);
  activeHost = host;
  activeRoot = root;

  root.render(
    <FeedbackOverlay
      payload={payload}
      onProbeElement={() => null}
      onClose={() => {
        root.unmount();
        host.remove();
      }}
      onSubmitRequest={onSubmit}
      onSaveDraftRequest={async () => {
        // noop in unit browser fixture
      }}
      onCaptureVisibleRequest={async () => makeCheckerboardPngDataUrl()}
    />,
  );
  return { shadow, host };
}

describe("FeedbackOverlay (Shadow DOM + Canvas + Accessibility)", () => {
  test("renders annotation editor in Shadow DOM modal, passes axe, and submits annotated payload", async () => {
    const screenshot = makeCheckerboardPngDataUrl();
    let submitted: SubmitFeedbackRequest | undefined;
    const { shadow } = mountInShadow(
      {
        type: "bf:open-overlay",
        mode: "screenshot-page",
        screenshotDataUrl: screenshot,
        trace: sampleTrace,
        suggestedProjectSlug: "the-storm",
        settings: DEFAULT_SETTINGS,
        bootstrap: {
          fetchedAt: "2026-12-31T20:00:00.000Z",
          trackerUrl: DEFAULT_SETTINGS.trackerUrl,
          projects: [
            {
              id: "p1",
              slug: "the-storm",
              name: "The Storm",
              color: "#22c55e",
            },
          ],
          labels: [],
        },
        trackerReachable: true,
      },
      async (req) => {
        submitted = req;
        return {
          ok: true,
          submission: {
            identifier: "AI-2901",
            title: req.title,
            pageUrl: req.trace.page.url,
            issueUrl: "https://tracker.tailnet-1a49.ts.net/issues/AI-2901",
            projectSlug: req.projectSlug,
            createdAt: "2026-12-31T20:01:00.000Z",
            mode: req.mode,
          },
        };
      },
    );

    await vi.waitFor(() => {
      const d = shadow.querySelector("dialog");
      expect(d?.open).toBe(true);
    });

    const dialog = shadow.querySelector("dialog");
    if (dialog === null) throw new Error("Dialog did not mount");

    const axeResults = await axe.run(dialog, {
      rules: { "color-contrast": { enabled: true } },
    });
    const serious = axeResults.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(serious).toEqual([]);

    const titleInput =
      shadow.querySelector<HTMLInputElement>('input[type="text"]');
    expect(titleInput).not.toBeNull();
    if (titleInput !== null) {
      await userEvent.fill(titleInput, "Map legend broken");
    }

    await vi.waitFor(() => {
      const btn = shadow.querySelector<HTMLButtonElement>(
        'button[type="submit"]',
      );
      expect(btn?.disabled).toBe(false);
    });

    shadow.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();

    await vi.waitFor(() => {
      expect(submitted?.title).toBe("Map legend broken");
      expect(shadow.textContent).toContain("AI-2901");
    });

    expect(submitted?.projectSlug).toBe("the-storm");
    expect(submitted?.includeScreenshot).toBe(true);
  });

  test("destructively pixelates pixels under blur redaction rectangles", async () => {
    const base = makeCheckerboardPngDataUrl(200, 200);
    const rendered = await renderAnnotatedScreenshot(base, [
      {
        id: "blur-1",
        type: "blur",
        rect: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
      },
    ]);

    expect(rendered.dataUrl).not.toBe(base);
    expect(rendered.blob.type).toBe("image/png");
    expect(rendered.blob.size).toBeGreaterThan(100);
  });
});
