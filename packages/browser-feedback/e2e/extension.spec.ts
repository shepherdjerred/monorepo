import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { expect, test } from "vitest";
import { startMockServers } from "./mock-servers.ts";

const EXTENSION_DIST = path.resolve(import.meta.dirname, "../dist");

function buildTestTrace(pageUrl: string, includeDiagnostics: boolean) {
  return {
    version: 1,
    capturedAt: "2026-12-31T20:00:00.000Z",
    page: {
      url: pageUrl,
      title: "Fixture Site",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 1,
      scroll: { x: 0, y: 0 },
      userAgent: "Chromium",
      colorScheme: "light",
      timezone: "UTC",
      capturedAt: "2026-12-31T20:00:00.000Z",
    },
    console: includeDiagnostics
      ? [
          {
            timestamp: "2026-12-31T20:00:00.000Z",
            level: "error",
            message: "Error with Bearer topsecretvalue123",
          },
        ]
      : [],
    network: includeDiagnostics
      ? [
          {
            id: "fetch-1",
            timestamp: "2026-12-31T20:00:00.000Z",
            url: `${pageUrl}/api/fail?token=secret999`,
            method: "GET",
            statusCode: 500,
            type: "fetch",
            durationMs: 42,
            failed: true,
            source: "fetch",
          },
        ]
      : [],
  };
}

async function submitFromExtensionPage(
  page: Page,
  payload: Record<string, unknown>,
  withPng: boolean,
): Promise<unknown> {
  return await page.evaluate(
    async ({ body, attachPng }): Promise<unknown> => {
      let screenshotPatch: Record<string, unknown> = {};
      if (attachPng) {
        const canvas = document.createElement("canvas");
        canvas.width = 16;
        canvas.height = 16;
        const ctx = canvas.getContext("2d");
        if (ctx !== null) {
          ctx.fillStyle = "#176b4d";
          ctx.fillRect(0, 0, 16, 16);
        }
        const tinyPng = canvas.toDataURL("image/png");
        screenshotPatch = {
          screenshotDataUrl: tinyPng,
          annotatedScreenshotDataUrl: tinyPng,
        };
      }
      return await globalThis.chrome.runtime.sendMessage({
        ...body,
        ...screenshotPatch,
      });
    },
    { body: payload, attachPng: withPng },
  );
}

test("loads MV3 extension, configures mock Tracker, captures screenshot + trace, and submits issue", async () => {
  const servers = startMockServers();
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "bf-e2e-"));

  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      channel: "chromium",
      args: [
        `--disable-extensions-except=${EXTENSION_DIST}`,
        `--load-extension=${EXTENSION_DIST}`,
      ],
    });

    try {
      let [worker] = context.serviceWorkers();
      worker ??= await context.waitForEvent("serviceworker", {
        timeout: 15_000,
      });
      const extensionId = new URL(worker.url()).host;
      expect(extensionId.length).toBeGreaterThan(10);

      const optionsPage = await context.newPage();
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
      await optionsPage.fill("#bf-tracker-url", servers.trackerUrl);
      await optionsPage.click('button:has-text("Test Tracker connection")');
      await optionsPage
        .locator('[role="status"]')
        .filter({ hasText: "Connected to Tracker (1 projects, 1 labels)" })
        .waitFor({ timeout: 5000 });
      await optionsPage.click('button:has-text("Save settings")');
      await optionsPage
        .locator('[role="status"]')
        .filter({ hasText: "Saved settings" })
        .waitFor({ timeout: 5000 });

      const targetPage = await context.newPage();
      await targetPage.goto(servers.fixtureUrl);
      await targetPage.waitForLoadState("networkidle");

      const popupPage = await context.newPage();
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);
      await popupPage
        .locator(".status-pill")
        .filter({ hasText: "Tracker connected" })
        .waitFor({ timeout: 5000 });

      const submitResult = await submitFromExtensionPage(
        optionsPage,
        {
          type: "bf:submit",
          mode: "screenshot-page",
          title: "Broken Action button misaligned",
          comment: "Observed on fixture page.",
          kind: "bug",
          urgency: "high",
          projectSlug: "the-storm",
          includeScreenshot: true,
          includeConsole: true,
          includeNetwork: true,
          includePageContext: true,
          annotations: [
            {
              id: "pin-1",
              type: "pin",
              number: 1,
              x: 0.4,
              y: 0.5,
              color: "#dc2626",
              note: "Button overflows card",
            },
          ],
          trace: buildTestTrace(servers.fixtureUrl, true),
        },
        true,
      );

      expect(submitResult).toMatchObject({
        ok: true,
        submission: { identifier: "AI-2901", projectSlug: "the-storm" },
      });
      expect(servers.uploads.map((u) => u.filename)).toEqual([
        "screenshot.png",
        "trace.json",
      ]);
      expect((servers.uploads[0]?.actorHeader ?? "").length).toBeGreaterThan(
        10,
      );

      expect(servers.createdIssues).toHaveLength(1);
      const [issue] = servers.createdIssues;
      if (issue === undefined) throw new Error("Expected created issue");
      expect(issue.teamKey).toBe("AI");
      expect(issue.stateType).toBe("triage");
      expect(issue.labels).toEqual(["browser-feedback"]);
      expect(issue.attachmentIds).toEqual(["att-1", "att-2"]);
      expect(issue.description).toContain("1. Button overflows card");
      expect(issue.description).toContain(
        "![Annotated screenshot](/attachments/att-1/screenshot.png)",
      );
      expect(issue.description).not.toContain("topsecretvalue123");
      expect(issue.description).not.toContain("secret999");

      servers.setOnline(false);
      const offlineResult = await submitFromExtensionPage(
        optionsPage,
        {
          type: "bf:submit",
          mode: "text",
          title: "Offline capture test",
          comment: "Should save as draft.",
          kind: "improvement",
          urgency: null,
          projectSlug: null,
          includeScreenshot: false,
          includeConsole: false,
          includeNetwork: false,
          includePageContext: true,
          annotations: [],
          trace: buildTestTrace(servers.fixtureUrl, false),
        },
        false,
      );
      expect(offlineResult).toMatchObject({ ok: false });

      await popupPage.reload();
      await popupPage
        .locator("text=Pending drafts")
        .waitFor({ state: "visible", timeout: 5000 });
      await popupPage
        .locator("text=Offline capture test")
        .waitFor({ state: "visible", timeout: 5000 });
      await popupPage
        .locator("text=AI-2901")
        .waitFor({ state: "visible", timeout: 5000 });
    } finally {
      await context.close();
    }
  } finally {
    await servers.close();
    await rm(userDataDir, { recursive: true, force: true });
  }
});
