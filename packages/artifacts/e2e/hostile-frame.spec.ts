/**
 * A hostile artifact tries to reach the app from inside the viewer's frame.
 * The page is published through the upload API like any other and framed by the
 * real focused view; the app listener's request log (`e2e/start.ts`) then proves
 * what reached the app. The log sits in front of every handler, so a request
 * that is blocked in the browser never shows up in it.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";
import { resetAndSeed, sharedFixtures } from "./review-setup.ts";
import { publishFixture } from "./seed.ts";
import type { LoggedRequest } from "./start.ts";

const PROBE = "/api/_e2e/probe";

const LoggedRequestsSchema = z.array(
  z.strictObject({
    method: z.string(),
    path: z.string(),
    site: z.string().nullable(),
    mode: z.string().nullable(),
    dest: z.string().nullable(),
  }),
);

function appUrl(baseURL: string | undefined): string {
  if (baseURL === undefined) throw new Error("baseURL is not configured");
  return baseURL;
}

async function requestLog(baseURL: string): Promise<LoggedRequest[]> {
  const response = await fetch(`${baseURL}/api/_e2e/requests`);
  expect(response.status).toBe(200);
  return LoggedRequestsSchema.parse(await response.json());
}

async function clearLog(baseURL: string): Promise<void> {
  const response = await fetch(`${baseURL}/api/_e2e/requests`, {
    method: "DELETE",
  });
  expect(response.status).toBe(204);
}

/** Every route a hostile page can use to move itself or a popup onto the app. */
function hostilePage(appOrigin: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Hostile</title></head>
<body>
<h1 id="marker">Hostile fixture</h1>
<form id="post" method="post" action="${appOrigin}${PROBE}"><input name="x" value="1"><button id="submit-post">Post to the app</button></form>
<form id="get" method="get" action="${appOrigin}${PROBE}"><button id="submit-get">Get the app</button></form>
<form id="popup" method="post" action="${appOrigin}${PROBE}" target="_blank"><button id="submit-popup">Post from a popup</button></form>
</body>
</html>
`;
}

async function publishHostile(baseURL: string): Promise<string> {
  const { dir } = await sharedFixtures();
  const folder = path.join(dir, "hostile");
  await mkdir(folder, { recursive: true });
  const absPath = path.join(folder, "index.html");
  await writeFile(absPath, hostilePage(baseURL));
  const { artifactId } = await publishFixture(baseURL, {
    board: "hostile",
    title: "Hostile",
    files: [{ path: "index.html", mediaType: "text/html", absPath }],
    entryPath: "index.html",
  });
  return artifactId;
}

async function openHostile(page: Page, baseURL: string) {
  const artifactId = await publishHostile(baseURL);
  await page.goto(`/a/${artifactId}`);
  const frame = page.frameLocator("[data-testid=artifact-frame]");
  await expect(frame.locator("#marker")).toBeVisible();
  return frame;
}

/** Activates the frame the way a reviewer does, so its page takes clicks. */
async function activate(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Click to interact" }).click();
  await expect(page.getByTestId("artifact-frame")).toHaveJSProperty(
    "inert",
    false,
  );
}

test.beforeEach(async ({ baseURL }) => {
  await resetAndSeed(baseURL);
  await clearLog(appUrl(baseURL));
});

/** What reached the app listener at the probe path, as it logged it. */
async function probeHits(baseURL: string): Promise<LoggedRequest[]> {
  const log = await requestLog(baseURL);
  return log.filter((entry) => entry.path === PROBE);
}

for (const [name, selector] of [
  ["POST form with no target", "#submit-post"],
  ["GET form with no target", "#submit-get"],
] as const) {
  test(`a framed ${name} never reaches the app`, async ({
    page,
    baseURL,
    browserName,
  }) => {
    const app = appUrl(baseURL);
    const frame = await openHostile(page, app);
    await activate(page);
    const consoleLines: string[] = [];
    page.on("console", (message) => {
      consoleLines.push(message.text());
    });
    await clearLog(app);
    await frame.locator(selector).click();
    // A blocked navigation settles at once; wait long enough for a sent one.
    await page.waitForTimeout(1500);
    expect(await probeHits(app)).toEqual([]);
    // Whatever the frame shows now (Chromium paints an error page for a
    // navigation its CSP checks refuse), it is never the app.
    expect(page.frames().map((entry) => entry.url())).not.toContainEqual(
      expect.stringContaining(PROBE),
    );
    if (browserName === "chromium")
      // form-action 'none' is what refuses it: reported by the frame's own policy.
      expect(consoleLines.join("\n")).toContain("form-action 'none'");
  });
}

test("a framed form that opens a popup never reaches the app", async ({
  page,
  baseURL,
  context,
}) => {
  const app = appUrl(baseURL);
  const frame = await openHostile(page, app);
  await activate(page);
  await clearLog(app);
  const popups: string[] = [];
  context.on("page", (popup) => {
    popups.push(popup.url());
  });
  await frame.locator("#submit-popup").click();
  await page.waitForTimeout(1500);
  expect(await probeHits(app)).toEqual([]);
  expect(popups.filter((url) => url.includes(PROBE))).toEqual([]);
});
