import type {
  ApprovalKind,
  ApprovalRequest,
  ApprovalRisk,
} from "@shepherdjerred/iris-protocol/approvals";
import type { ApprovalActionDecision } from "#src/features/approvals/use-resolve-approval.ts";

export type GrantButtonDecision = Exclude<ApprovalActionDecision, "deny">;

export type GrantButton = {
  readonly decision: GrantButtonDecision;
  readonly label: string;
  readonly ariaLabel?: string | undefined;
  readonly busyLabel: string;
  readonly variant: "secondary" | "primary";
  readonly featured: boolean;
};

export type ApprovalMetaSummary = {
  readonly title: string;
  readonly risk: ApprovalRisk;
  readonly riskLabel: string;
  readonly scopeLabel: string;
};

export const APPROVAL_KIND_TITLES: Readonly<Record<ApprovalKind, string>> = {
  mc_command: "Live TSMC Command",
  discord_write: "Send Discord Message",
  send_imessage: "Send iMessage",
  send_email: "Send Email",
  obsidian_write: "Write Obsidian Note",
  tracker_write: "Tracker (SJ) Write",
  ha_call: "Home Assistant Action",
  credential_exec: "1Password Credential",
  credential_browser_fill: "Browser Credential Fill",
  vault_login: "Passkey Login",
  vault_card: "Passkey Card",
  vault_identity: "Passkey Identity",
};

const DEFAULT_RISK_BY_KIND: Readonly<Record<ApprovalKind, ApprovalRisk>> = {
  send_imessage: "high",
  send_email: "high",
  discord_write: "high",
  credential_exec: "high",
  credential_browser_fill: "high",
  vault_login: "high",
  vault_card: "high",
  vault_identity: "high",
  mc_command: "medium",
  ha_call: "medium",
  tracker_write: "medium",
  obsidian_write: "low",
};

const RISK_LABELS: Readonly<Record<ApprovalRisk, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

const RICH_SUMMARY_COVERED_KEYS: Partial<
  Record<ApprovalKind, readonly string[]>
> = {
  mc_command: ["commandText", "command", "args"],
  discord_write: [
    "messagePreview",
    "message",
    "content",
    "commandText",
    "slashCommand",
    "command",
    "channelId",
    "channelName",
    "channel",
    "args",
  ],
  send_imessage: ["to", "bodyPreview", "body"],
  send_email: ["to", "subject", "bodyPreview", "body"],
  obsidian_write: ["relativePath", "contentPreview", "diffLines"],
  ha_call: [
    "service",
    "target",
    "entityId",
    "entity_id",
    "commandText",
    "eventType",
    "args",
  ],
  credential_exec: ["itemRef", "envVar", "commandLine", "command"],
};

const APPROVE_ONCE_PRIMARY: GrantButton = {
  decision: "approve_once",
  label: "Approve once",
  busyLabel: "Approving…",
  variant: "primary",
  featured: false,
};

const APPROVE_ONCE_SECONDARY: GrantButton = {
  decision: "approve_once",
  label: "Once",
  ariaLabel: "Approve once",
  busyLabel: "Approving…",
  variant: "secondary",
  featured: false,
};

const ALLOW_10M_BUTTON: GrantButton = {
  decision: "approve_10m",
  label: "Allow 10m",
  busyLabel: "Approving…",
  variant: "secondary",
  featured: false,
};

const ALLOW_10M_SHORT_BUTTON: GrantButton = {
  decision: "approve_10m",
  label: "10m",
  ariaLabel: "Allow 10m",
  busyLabel: "Approving…",
  variant: "secondary",
  featured: false,
};

const ALLOW_CHAT_BUTTON: GrantButton = {
  decision: "approve_chat",
  label: "Allow in chat",
  busyLabel: "Approving…",
  variant: "secondary",
  featured: false,
};

const ALLOW_MC_CHAT_BUTTON: GrantButton = {
  decision: "approve_chat",
  label: "Allow MC in chat",
  busyLabel: "Approving…",
  variant: "primary",
  featured: true,
};

const ALWAYS_ALLOW_BUTTON: GrantButton = {
  decision: "always_allow",
  label: "Always allow",
  busyLabel: "Approving…",
  variant: "secondary",
  featured: false,
};

export function isVaultKind(kind: ApprovalKind): boolean {
  return (
    kind === "vault_login" || kind === "vault_card" || kind === "vault_identity"
  );
}

export function getApprovalTitle(kind: ApprovalKind): string {
  return APPROVAL_KIND_TITLES[kind];
}

export function parseApprovalRisk(value: unknown): ApprovalRisk | null {
  if (value === "low" || value === "medium" || value === "high") return value;
  return null;
}

export function resolveApprovalRisk(item: {
  readonly kind: ApprovalKind;
  readonly risk?: ApprovalRisk | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}): ApprovalRisk {
  const explicit = parseApprovalRisk(item.risk);
  if (explicit !== null) return explicit;
  const fromDetails = parseApprovalRisk(item.details?.["risk"]);
  if (fromDetails !== null) return fromDetails;
  if (item.kind === "obsidian_write") {
    const mode = item.details?.["mode"];
    const existed = item.details?.["existed"] === true;
    if (mode === "overwrite" || (existed && mode !== "append")) return "medium";
    return "low";
  }
  if (item.kind === "tracker_write" && item.details?.["destructive"] === true) {
    return "high";
  }
  return DEFAULT_RISK_BY_KIND[item.kind];
}

export function getRiskLabel(risk: ApprovalRisk): string {
  return RISK_LABELS[risk];
}

function stripPrefix(value: string, prefix: string): string {
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

function capitalizeWord(word: string): string {
  if (word.length === 0) return word;
  return `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`;
}

function formatMcScope(scopeKey: string): string {
  const rest = stripPrefix(scopeKey, "mc:").trim();
  if (rest === "" || rest === "live") return "Live TSMC server";
  if (rest.startsWith("live:")) return `Live TSMC · ${rest.slice(5)}`;
  if (rest === "sandbox") return "TSMC sandbox";
  if (rest.startsWith("sandbox:")) return `TSMC sandbox · ${rest.slice(8)}`;
  return `TSMC · ${rest.replaceAll(":", " · ")}`;
}

function formatDiscordScope(scopeKey: string): string {
  const rest = stripPrefix(scopeKey, "discord:").trim();
  const parts = rest.split(":").filter((part) => part.length > 0);
  const [action, target, extra] = parts;
  if (action === "send" && target !== undefined) {
    return `Discord channel #${target.replace(/^#+/u, "")}`;
  }
  if (action === "slash") {
    const cmd = (extra ?? target ?? "").replace(/^\/+/u, "");
    return cmd.length > 0 ? `Discord /${cmd}` : "Discord slash command";
  }
  if (action === "voice") {
    return target === undefined
      ? "Discord voice"
      : `Discord voice #${target.replace(/^#+/u, "")}`;
  }
  return parts.length > 0 ? `Discord · ${parts.join(" · ")}` : "Discord";
}

function readDetailString(
  details: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | null {
  const value = details?.[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatVaultSlugLabel(slug: string): string {
  const words = slug
    .trim()
    .split(/[-_]+/u)
    .filter((part) => part.length > 0)
    .map((part) => capitalizeWord(part));
  if (words.length === 0) return "Obsidian Vault";
  const joined = words.join(" ");
  return /\bvault$/iu.test(joined) ? joined : `${joined} Vault`;
}

function formatObsidianScope(
  scopeKey: string,
  details?: Readonly<Record<string, unknown>>,
): string {
  const rest = stripPrefix(scopeKey, "obsidian:").trim();
  const [rawVault = "", ...folderParts] = rest.split(":");
  const explicitLabel = readDetailString(details, "vaultLabel");
  const detailVault = readDetailString(details, "vault");
  const vaultName =
    explicitLabel ??
    (detailVault === null
      ? formatVaultSlugLabel(rawVault)
      : formatVaultSlugLabel(detailVault));
  const folder = folderParts.join(":").trim();
  if (folder === "" || folder === ".") return vaultName;
  return `${vaultName} · ${folder}`;
}

function formatHaScope(scopeKey: string): string {
  const rest = stripPrefix(scopeKey, "ha:").trim();
  if (rest === "") return "Home Assistant";
  if (rest.startsWith("event:"))
    return `Home Assistant · event ${rest.slice(6)}`;
  return `Home Assistant · ${rest.replaceAll(":", " · ")}`;
}

function formatTrackerScope(scopeKey: string): string {
  const rest = stripPrefix(scopeKey, "tracker:").trim();
  const [team, mode] = rest.split(":");
  if (team === undefined || team === "") return "Tracker";
  if (mode === "delete") return `Tracker · ${team} (delete)`;
  if (mode !== undefined && mode !== "") return `Tracker · ${team} · ${mode}`;
  return `Tracker · ${team}`;
}

function formatCredentialScope(scopeKey: string): string {
  const trimmed = scopeKey.trim();
  const schemeIdx = trimmed.indexOf("://");
  const minSplitIdx = schemeIdx === -1 ? 0 : schemeIdx + 2;
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon > minSplitIdx) {
    const itemRef = trimmed.slice(0, lastColon);
    const cmdHead = trimmed.slice(lastColon + 1);
    return `1Password · ${itemRef} · ${cmdHead}`;
  }
  return trimmed.length > 0 ? `1Password · ${trimmed}` : "1Password";
}

function formatVaultScope(kind: ApprovalKind, scopeKey: string): string {
  const rest = scopeKey.trim().replace(/^(?:login|card|identity|vault):/u, "");
  const title = getApprovalTitle(kind);
  return rest.length > 0 ? `${title} · ${rest}` : title;
}

const SCOPE_FORMATTERS: Readonly<
  Record<ApprovalKind, (scopeKey: string) => string>
> = {
  mc_command: formatMcScope,
  discord_write: formatDiscordScope,
  obsidian_write: formatObsidianScope,
  ha_call: formatHaScope,
  tracker_write: formatTrackerScope,
  send_imessage: (scopeKey) => {
    const rest = stripPrefix(scopeKey.trim(), "imessage:");
    return rest.length > 0 ? `iMessage · ${rest}` : "iMessage";
  },
  send_email: (scopeKey) => {
    const rest = stripPrefix(scopeKey.trim(), "email:");
    return rest.length > 0 ? `Email · ${rest}` : "Email";
  },
  credential_exec: formatCredentialScope,
  credential_browser_fill: (scopeKey) => {
    const rest = scopeKey.trim().replace(/^(?:browser|fill):/u, "");
    return rest.length > 0 ? `Browser · ${rest}` : "Browser Credential";
  },
  vault_login: (scopeKey) => formatVaultScope("vault_login", scopeKey),
  vault_card: (scopeKey) => formatVaultScope("vault_card", scopeKey),
  vault_identity: (scopeKey) => formatVaultScope("vault_identity", scopeKey),
};

export function formatApprovalScope(
  kind: ApprovalKind,
  scopeKey: string,
  details?: Readonly<Record<string, unknown>>,
): string {
  if (kind === "obsidian_write") {
    return formatObsidianScope(scopeKey, details);
  }
  return SCOPE_FORMATTERS[kind](scopeKey);
}

export function getApprovalMeta(item: {
  readonly kind: ApprovalKind;
  readonly scopeKey: string;
  readonly risk?: ApprovalRisk | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}): ApprovalMetaSummary {
  const risk = resolveApprovalRisk(item);
  return {
    title: getApprovalTitle(item.kind),
    risk,
    riskLabel: getRiskLabel(risk),
    scopeLabel: formatApprovalScope(item.kind, item.scopeKey, item.details),
  };
}

function hasMeaningfulDetail(value: unknown): boolean {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.toLowerCase() !== "unknown";
  }
  return Array.isArray(value) && value.length > 0;
}

export function shouldShowApprovalSummary(
  item: Pick<ApprovalRequest, "kind" | "summary" | "details">,
): boolean {
  if (item.summary.trim() === "") return false;
  const keys = RICH_SUMMARY_COVERED_KEYS[item.kind];
  if (keys === undefined) return true;
  return !keys.some((key) => hasMeaningfulDetail(item.details[key]));
}

export function getGrantButtons(
  item: Pick<ApprovalRequest, "kind" | "sessionId" | "details">,
  options?: { readonly includeAlwaysAllow?: boolean | undefined },
): readonly GrantButton[] {
  if (
    item.details["allowTimedGrant"] === false ||
    item.kind === "discord_write" ||
    isVaultKind(item.kind)
  ) {
    return [APPROVE_ONCE_PRIMARY];
  }
  const allowChat = item.sessionId !== "home";
  if (item.kind === "mc_command") {
    return allowChat
      ? [ALLOW_10M_BUTTON, APPROVE_ONCE_SECONDARY, ALLOW_MC_CHAT_BUTTON]
      : [ALLOW_10M_BUTTON, APPROVE_ONCE_PRIMARY];
  }
  if (item.kind === "tracker_write") {
    return allowChat
      ? [ALLOW_CHAT_BUTTON, ALLOW_10M_SHORT_BUTTON, APPROVE_ONCE_PRIMARY]
      : [ALLOW_10M_BUTTON, APPROVE_ONCE_PRIMARY];
  }
  const buttons: GrantButton[] = allowChat
    ? [ALLOW_CHAT_BUTTON, ALLOW_10M_SHORT_BUTTON]
    : [ALLOW_10M_BUTTON];
  if (options?.includeAlwaysAllow === true) buttons.push(ALWAYS_ALLOW_BUTTON);
  buttons.push(APPROVE_ONCE_PRIMARY);
  return buttons;
}
