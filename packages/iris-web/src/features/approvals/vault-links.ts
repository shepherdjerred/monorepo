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
