/**
 * Probes a console server's `/healthz`, SPA HTML shell, and linked JavaScript
 * asset during in-image `--smoke` verification.
 */
export async function verifyConsoleSpaSmoke(options: {
  readonly origin: string;
  readonly pagePath?: string;
  readonly headers?: Readonly<Record<string, string>>;
}): Promise<void> {
  const { origin, pagePath = "/", headers } = options;
  const health = await fetch(`${origin}/healthz`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!health.ok) {
    throw new Error(
      `Smoke /healthz failed with status ${String(health.status)}`,
    );
  }

  const init = headers === undefined ? undefined : { headers };
  const page = await fetch(`${origin}${pagePath}`, init);
  const html = await page.text();
  if (!page.ok || !html.includes('<div id="root"></div>')) {
    throw new Error(
      `Smoke ${pagePath} did not serve the SPA shell (status ${String(page.status)})`,
    );
  }

  const assetPath = /src="([^"]+\.js)"/u.exec(html)?.[1];
  if (assetPath === undefined) {
    throw new Error(
      `Smoke ${pagePath} HTML did not reference a built JS asset`,
    );
  }
  const asset = await fetch(new URL(assetPath, origin), init);
  if (!asset.ok) {
    throw new Error(
      `Smoke JS asset ${assetPath} failed with status ${String(asset.status)}`,
    );
  }
}
