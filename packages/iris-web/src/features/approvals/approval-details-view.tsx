import type { ApprovalRequest } from "@shepherdjerred/iris-protocol/approvals";
import { ExternalLink, KeyRound, PanelRightOpen } from "lucide-react";
import {
  ApprovalDiffView,
  parseDiffLines,
} from "#src/features/approvals/approval-diff-view.tsx";
import {
  ApprovalKvList,
  ExpandablePreview,
  readNumber,
  readString,
  readStringList,
  type DetailRecord,
  type KvRow,
} from "#src/features/approvals/approval-field-utils.tsx";
import {
  CredentialExecCard,
  DiscordWriteCard,
  GenericDetailsCard,
  HaCallCard,
  IMessageCard,
  McCommandCard,
  VaultRequestCard,
} from "#src/features/approvals/approval-kind-cards.tsx";
import { ForumWriteCard } from "#src/features/approvals/forum-write-card.tsx";
import { buildVaultDeepLink } from "#src/features/approvals/vault-links.ts";
import { closeAnimatedDialog } from "#src/features/shell/menu-hooks.tsx";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";

function ObsidianWriteDetails({
  details,
  compact,
}: {
  readonly details: DetailRecord;
  readonly compact: boolean;
}) {
  const { openWorkbench } = useWorkbench();
  const vaultLabel = readString(details, "vaultLabel", "Obsidian");
  const relPath = readString(details, "relativePath");
  const mode = readString(details, "mode", "write");
  const reason = readString(details, "reason");
  const existed = details["existed"] === true;
  const prevBytes = readNumber(details, "previousBytes");
  const newBytes = readNumber(details, "newBytes");
  const preview = readString(details, "contentPreview");
  const truncated = details["truncated"] === true;
  const diffLines = parseDiffLines(details["diffLines"]);
  const diffTruncated = details["diffTruncated"] === true;

  const modeLabel =
    mode === "append" ? "Append" : existed ? "Overwrite" : "New note";
  const sizeLabel = existed
    ? `${String(prevBytes)} B → ${mode === "append" ? `+${String(newBytes)} B` : `${String(newBytes)} B`}`
    : `${String(newBytes)} B`;

  return (
    <div className="iris-approval-card-body">
      <div className="iris-approval-dock-head">
        <span className="iris-approval-meta-row">
          <code className="iris-approval-mono">
            {relPath === "" ? vaultLabel : relPath}
          </code>
          <span className="iris-approval-tag">{modeLabel}</span>
        </span>
        <span className="iris-approval-bytes">{sizeLabel}</span>
      </div>
      {reason === "" ? null : <p className="iris-approval-hint">{reason}</p>}
      {diffLines.length > 0 ? (
        <ApprovalDiffView
          lines={diffLines}
          truncated={diffTruncated}
          compact={compact}
        />
      ) : (
        <ExpandablePreview
          text={preview}
          truncated={truncated}
          compact={compact}
        />
      )}
      {compact ? null : (
        <div>
          <button
            type="button"
            className="iris-btn iris-btn-quiet iris-btn-sm"
            onClick={(event) => {
              openWorkbench({
                kind: "obsidian_diff",
                title:
                  relPath === "" ? `${vaultLabel} · ${modeLabel}` : relPath,
                vaultLabel,
                relativePath: relPath,
                mode,
                existed,
                previousBytes: prevBytes,
                newBytes,
                reason,
                contentPreview: preview,
                truncated,
              });
              closeAnimatedDialog(event.currentTarget.closest("dialog"));
            }}
          >
            <PanelRightOpen size={13} aria-hidden="true" />
            Inspect in side panel
          </button>
        </div>
      )}
    </div>
  );
}

function EmailSendDetails({
  details,
  compact,
}: {
  readonly details: DetailRecord;
  readonly compact: boolean;
}) {
  const from = readString(details, "from");
  const to = readStringList(details, "to");
  const cc = readStringList(details, "cc");
  const bcc = readStringList(details, "bcc");
  const subject = readString(details, "subject");
  const bodyPreview =
    readString(details, "bodyPreview") || readString(details, "body");
  const truncated = details["truncated"] === true;
  const dryRun = details["dryRun"] === true;
  const attachments = readStringList(details, "attachments");

  const rows: KvRow[] = [];
  if (from !== "") rows.push({ label: "From", value: from });
  if (to.length > 0) rows.push({ label: "To", value: to.join(", ") });
  if (cc.length > 0) rows.push({ label: "Cc", value: cc.join(", ") });
  if (bcc.length > 0) rows.push({ label: "Bcc", value: bcc.join(", ") });

  return (
    <div className="iris-approval-card-body">
      <div className="iris-approval-msg-card">
        <div className="iris-approval-box-head">
          <span className="iris-approval-title">
            {subject === "" ? "Email draft" : subject}
          </span>
          <span className="iris-approval-tag">
            {dryRun ? "Dry-run" : "Apple Mail"}
          </span>
        </div>
        <div className="iris-approval-msg-body iris-approval-card-body">
          <ApprovalKvList rows={rows} />
          {attachments.length === 0 ? null : (
            <div className="iris-chip-row">
              {attachments.map((name) => (
                <span key={name} className="iris-approval-tag">
                  {name}
                </span>
              ))}
            </div>
          )}
          <ExpandablePreview
            text={bodyPreview}
            truncated={truncated}
            compact={compact}
            variant="bubble"
          />
        </div>
      </div>
    </div>
  );
}

function TrackerWriteDetails({
  details,
  compact,
}: {
  readonly details: DetailRecord;
  readonly compact: boolean;
}) {
  const team = readString(details, "team", "SJ");
  const operation = readString(details, "operation", "write");
  const title = readString(details, "title");
  const project = readString(details, "project");
  const state = readString(details, "state");
  const targets = readStringList(details, "targets");
  const labels = readStringList(details, "labels");
  const bodyPreview = readString(details, "bodyPreview");
  const truncated = details["truncated"] === true;
  const destructive = details["destructive"] === true;

  return (
    <div className="iris-approval-card-body">
      <div className="iris-approval-meta-row">
        <span className="iris-approval-code-chip">
          {team} · {operation}
        </span>
        {destructive ? (
          <span className="iris-approval-tag">Once only</span>
        ) : null}
        {project === "" ? null : (
          <span className="iris-approval-scope">{project}</span>
        )}
        {state === "" ? null : (
          <span className="iris-approval-tag">{state}</span>
        )}
      </div>
      {targets.length === 0 ? null : (
        <div className="iris-chip-row">
          {targets.map((target) => (
            <code key={target} className="iris-inline-code">
              {target}
            </code>
          ))}
        </div>
      )}
      {title === "" ? null : (
        <div className="iris-approval-subject">{title}</div>
      )}
      {labels.length === 0 ? null : (
        <div className="iris-chip-row">
          {labels.map((label) => (
            <span key={label} className="iris-pill">
              {label}
            </span>
          ))}
        </div>
      )}
      <ExpandablePreview
        text={bodyPreview}
        truncated={truncated}
        compact={compact}
      />
    </div>
  );
}

export function formatRuleExpiry(
  expiresAt: string | undefined,
  nowMs: number,
): string | null {
  if (expiresAt === undefined) return null;
  if (nowMs <= 0) return "Timed";
  const diffMs = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "Expiring";
  const mins = Math.ceil(diffMs / 60_000);
  return mins <= 1 ? "Expires in <1m" : `Expires in ${String(mins)}m`;
}

export function ApprovalDetailsView({
  item,
  compact = false,
}: {
  readonly item: ApprovalRequest;
  readonly compact?: boolean;
}) {
  switch (item.kind) {
    case "mc_command":
      return <McCommandCard item={item} />;
    case "discord_write":
      return <DiscordWriteCard item={item} compact={compact} />;
    case "forum_write":
      return <ForumWriteCard details={item.details} compact={compact} />;
    case "send_imessage":
      return <IMessageCard item={item} compact={compact} />;
    case "send_email":
      return <EmailSendDetails details={item.details} compact={compact} />;
    case "obsidian_write":
      return <ObsidianWriteDetails details={item.details} compact={compact} />;
    case "ha_call":
      return <HaCallCard item={item} />;
    case "credential_exec":
      return <CredentialExecCard item={item} />;
    case "tracker_write":
      return <TrackerWriteDetails details={item.details} compact={compact} />;
    case "credential_browser_fill":
    case "vault_login":
    case "vault_card":
    case "vault_identity":
      return <VaultRequestCard item={item} />;
    default:
      return <GenericDetailsCard details={item.details} />;
  }
}

export function VaultSummaryCard({
  vaultUrl,
  summary,
}: {
  readonly vaultUrl: string | null;
  readonly summary:
    | {
        readonly passkeysCount: number;
        readonly itemsCount: number;
        readonly grantsCount: number;
        readonly grants: readonly {
          readonly id: string;
          readonly domain: string;
          readonly title: string;
          readonly hint: string;
          readonly scope?: "chat" | "global" | undefined;
          readonly chatSessionId?: string | null | undefined;
          readonly expiresAt: string;
        }[];
      }
    | null
    | undefined;
}) {
  const dashboardHref = buildVaultDeepLink(vaultUrl, "/");
  if (dashboardHref === null) return null;
  const base = dashboardHref.replace(/\/+$/u, "");
  const deepLinks = [
    { label: "Login Grants", href: `${base}/#grants` },
    { label: "Synced Items", href: `${base}/#items` },
    { label: "Passkeys", href: `${base}/setup` },
    { label: "Sync Tokens", href: `${base}/#sync` },
  ];
  const metaText =
    summary === null || summary === undefined
      ? "Protected origin (:8445)"
      : `${String(summary.itemsCount)} items · ${String(summary.passkeysCount)} passkey${summary.passkeysCount === 1 ? "" : "s"}${summary.grantsCount > 0 ? ` · ${String(summary.grantsCount)} active` : ""}`;
  const grants = summary?.grants ?? [];

  return (
    <section
      className="iris-vault-compact-bar"
      aria-label="Iris Vault overview"
    >
      <div className="iris-vault-compact-row">
        <div className="iris-vault-compact-info">
          <KeyRound size={15} aria-hidden="true" className="iris-vault-icon" />
          <strong>Iris Vault</strong>
          <span className="iris-vault-compact-meta">{metaText}</span>
        </div>
        <a
          href={`${base}/`}
          target="_blank"
          rel="noopener noreferrer"
          className="iris-btn iris-btn-sm"
        >
          Open Vault
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      </div>
      <details className="iris-vault-more">
        <summary className="iris-vault-more-summary">
          Vault shortcuts
          {grants.length > 0 ? ` · ${String(grants.length)} remembered` : ""}
        </summary>
        <div className="iris-vault-more-body">
          {grants.length > 0 ? (
            <div className="iris-chip-row">
              {grants.slice(0, 5).map((g) => (
                <span key={g.id} className="iris-pill">
                  {g.domain}
                  {g.scope === "chat" ? " (chat)" : ""}
                </span>
              ))}
            </div>
          ) : null}
          <div className="iris-chip-row">
            {deepLinks.map((link) => (
              <a
                key={link.label}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                className="iris-btn iris-btn-ghost iris-btn-sm"
              >
                {link.label}
                <ExternalLink size={11} aria-hidden="true" />
              </a>
            ))}
          </div>
        </div>
      </details>
    </section>
  );
}
