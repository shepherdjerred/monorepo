/**
 * The UI under the app host's Content-Security-Policy (`appPolicy` in
 * `src/domain/csp.ts`, served by `start.ts`): no route or viewer may trip it, so pdf.js, the terminal
 * player, markdown images, video and frames all work with only the content
 * origin allowed beyond 'self'.
 */
import { expect, test } from "@playwright/test";
import { useSeededViewers, type ViewerRoute } from "./viewer-ready.ts";

const openViewer = useSeededViewers();

test("the app sends the policy", async ({ request }) => {
  const response = await request.get("/");
  const policy = response.headers()["content-security-policy"] ?? "";
  expect(policy).toContain("default-src 'self'");
  expect(policy).toContain("frame-ancestors 'none'");
  // Only WebAssembly may compile; script text may not be evaluated.
  expect(policy.replaceAll("wasm-unsafe-eval", "")).not.toContain(
    "unsafe-eval",
  );
});

test("no route or viewer violates it", async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const seen: string[] = [];
    Reflect.set(globalThis, "__violations", seen);
    document.addEventListener("securitypolicyviolation", (event) => {
      seen.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  const routes: readonly ViewerRoute[] = [
    "inbox",
    "board",
    "outline",
    "htmlV2",
    "site",
    "png",
    "pdf",
    "mp4",
    "markdown",
    "cast",
    "mermaid",
    "bin",
  ];
  for (const route of routes) {
    await openViewer(page, route);
    // The next navigation replaces the document and its violation log.
    const violations = await page.evaluate("globalThis.__violations");
    expect(violations, `CSP violations on ${route}`).toEqual([]);
  }
});
