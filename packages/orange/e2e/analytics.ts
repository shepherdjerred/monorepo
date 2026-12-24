import type { Page } from "@playwright/test";

/** Records analytics events instead of loading the deployed tracker. */
export async function captureAnalytics(
  page: Page,
): Promise<() => Promise<unknown>> {
  await page.route("https://t.sjer.red/**", (route) => route.abort());
  await page.addInitScript(() => {
    const captured: unknown[] = [];
    Reflect.set(globalThis, "capturedEvents", captured);
    Reflect.set(globalThis, "sjAnalytics", {
      capture: (event: string, properties: unknown) => {
        captured.push([event, properties]);
      },
    });
  });
  return () =>
    page.evaluate((): unknown => Reflect.get(globalThis, "capturedEvents"));
}
