export function safeHttpsUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw.length === 0) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function buildVaultDeepLink(
  vaultUrl: string | null | undefined,
  suffix = "",
): string | null {
  const base = safeHttpsUrl(vaultUrl);
  if (base === null) return null;
  const trimmed = base.replace(/\/+$/u, "");
  return `${trimmed}${suffix}`;
}

export function buildPopupApprovalUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.set("popup", "1");
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

/**
 * Opens the root Iris Vault approval page as a centered, focused popup window
 * so Passkey Touch ID / Face ID feels like a native Iris sheet and auto-closes
 * back to chat upon approval. Returns true if a popup opened cleanly.
 */
export function openVaultApprovalPopup(rawUrl: string): boolean {
  const safe = safeHttpsUrl(rawUrl);
  if (safe === null) return false;
  const popupUrl = buildPopupApprovalUrl(safe);
  const width = 520;
  const height = 700;
  const left = Math.max(
    0,
    Math.round(globalThis.screenX + (globalThis.outerWidth - width) / 2),
  );
  const top = Math.max(
    0,
    Math.round(globalThis.screenY + (globalThis.outerHeight - height) / 2),
  );
  const features = `popup=yes,width=${String(width)},height=${String(height)},left=${String(left)},top=${String(top)},noopener,noreferrer`;
  const win = globalThis.open(popupUrl, "iris-vault-approve", features);
  return win !== null;
}
