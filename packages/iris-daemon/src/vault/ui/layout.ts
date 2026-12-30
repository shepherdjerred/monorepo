import { VAULT_CSS } from "./layout-styles.ts";

export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Exact geometric Iris lens/aperture emblem matching iris-web IrisMark. */
const IRIS_MARK_SVG = `<svg class="iris-brand-mark" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2.5 12C5.2 7.2 8.4 5 12 5s6.8 2.2 9.5 7c-2.7 4.8-5.9 7-9.5 7s-6.8-2.2-9.5-7Z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><circle cx="12" cy="12" r="3.4" stroke="currentColor" stroke-width="1.75"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg>`;

const MOON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;

const SUN_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`;

const THEME_TOGGLE_HTML = `<button type="button" id="vault-theme-toggle" class="btn btn-sm theme-toggle" title="Toggle light/dark theme">
  <span class="theme-icon theme-icon-dark" aria-hidden="true">${MOON_SVG}</span>
  <span class="theme-icon theme-icon-light" aria-hidden="true">${SUN_SVG}</span>
  <span class="visually-hidden theme-label-dark">Switch to dark theme</span>
  <span class="visually-hidden theme-label-light">Switch to light theme</span>
</button>`;

export function renderVaultPage(options: {
  readonly title: string;
  readonly activeNav?: "dashboard" | "passkeys" | "approve" | undefined;
  readonly bodyHtml: string;
  readonly irisUrl?: string | undefined;
  readonly popupMode?: boolean | undefined;
}): string {
  const popup = options.popupMode === true;
  const irisHref = options.irisUrl ?? "";
  const irisWordmark =
    !popup && irisHref.length > 0
      ? `<a class="brand-link" href="${escapeHtml(irisHref)}">${IRIS_MARK_SVG}<span>Iris</span></a>`
      : `<span class="brand-link">${IRIS_MARK_SVG}<span>Iris</span></span>`;
  const brandHtml = `${irisWordmark}<span class="crumb-sep" aria-hidden="true">/</span><span class="brand-section">Vault</span>`;
  const actionsHtml = popup
    ? `<div class="topbar-actions">
        ${THEME_TOGGLE_HTML}
        <button type="button" class="btn btn-sm" data-action="close-popup">Close</button>
      </div>`
    : `<div class="topbar-actions">
        <nav class="nav" aria-label="Vault navigation">
          <a class="nav-link" href="/"${options.activeNav === "dashboard" ? ' aria-current="page"' : ""}>Dashboard</a>
          <a class="nav-link" href="/setup"${options.activeNav === "passkeys" ? ' aria-current="page"' : ""}>Passkeys</a>
          ${irisHref.length > 0 ? `<a class="btn btn-sm" href="${escapeHtml(irisHref)}">← Back to Iris</a>` : ""}
        </nav>
        ${THEME_TOGGLE_HTML}
      </div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>${escapeHtml(options.title)} · Iris Vault</title>
  <style>${VAULT_CSS}</style>
  <script src="/assets/vault-client.js" defer></script>
</head>
<body>
  <header class="topbar">
    <div class="brand-crumb">
      ${brandHtml}
    </div>
    ${actionsHtml}
  </header>
  <main${popup ? ' class="popup-main"' : ""}>
    <div id="vault-status-banner" class="status-banner" role="status" aria-live="polite" hidden></div>
    ${options.bodyHtml}
  </main>
</body>
</html>`;
}
