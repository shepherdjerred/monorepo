export type PhotonConnectionState =
  | "unconfigured"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "stopped";

export type PhotonStatusSnapshot = {
  readonly state: PhotonConnectionState;
  readonly assignedPhoneMasked: string | null;
  readonly activeSessionId: string;
  readonly lastHeartbeatAt: string | null;
  readonly lastMessageAt: string | null;
  readonly lastError: string | null;
  readonly reconnectAttempts: number;
};

export function maskPhoneOrHandle(raw: string | null): string | null {
  if (raw === null || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (trimmed.includes("@")) {
    const [user = "", domain = ""] = trimmed.split("@");
    return `${user.slice(0, 2)}…@${domain}`;
  }
  const digits = trimmed.replaceAll(/\D/gu, "");
  return digits.length >= 4 ? `…${digits.slice(-4)}` : trimmed;
}

export function normalizePhotonHandle(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  if (trimmed.includes("@")) return trimmed.toLowerCase();
  const digits = trimmed.replaceAll(/\D/gu, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function isAllowedPhotonSender(
  senderId: string | undefined,
  owners: readonly string[],
): boolean {
  if (senderId === undefined || owners.length === 0) return false;
  const normalizedSender = normalizePhotonHandle(senderId);
  if (normalizedSender === "") return false;
  return owners.some(
    (owner) => normalizePhotonHandle(owner) === normalizedSender,
  );
}

export function sanitizePhotonError(
  error: unknown,
  secrets: readonly string[],
): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Photon bridge error";
  let cleaned = raw;
  for (const secret of secrets) {
    if (secret !== "") {
      cleaned = cleaned.replaceAll(secret, "[REDACTED]");
    }
  }
  return cleaned.slice(0, 300);
}

export function defaultUnconfiguredPhotonStatus(): PhotonStatusSnapshot {
  return {
    state: "unconfigured",
    assignedPhoneMasked: null,
    activeSessionId: "home",
    lastHeartbeatAt: null,
    lastMessageAt: null,
    lastError: null,
    reconnectAttempts: 0,
  };
}
