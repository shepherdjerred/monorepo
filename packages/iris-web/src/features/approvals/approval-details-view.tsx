import type { ActionItem } from "@shepherdjerred/iris-protocol/permissions";
import { ExternalLink, KeyRound, PanelRightOpen } from "lucide-react";
import type { ReactNode } from "react";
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

  return (
    <div className="iris-approval-card-body">
      <div className="iris-approval-meta-row">
        <span className="iris-approval-code-chip">
          {team} · {operation}
        </span>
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

type CardProps = { readonly item: ActionItem; readonly compact: boolean };

function renderGeneric({ item }: CardProps) {
  return <GenericDetailsCard details={item.details} />;
}

const CARD_BY_KIND: Readonly<
  Record<ActionItem["kind"], (props: CardProps) => ReactNode>
> = {
  mc_command: ({ item }) => <McCommandCard item={item} />,
  discord_write: (props) => <DiscordWriteCard {...props} />,
  forum_write: ({ item, compact }) => (
    <ForumWriteCard details={item.details} compact={compact} />
  ),
  send_imessage: (props) => <IMessageCard {...props} />,
  send_email: ({ item, compact }) => (
    <EmailSendDetails details={item.details} compact={compact} />
  ),
  obsidian_write: ({ item, compact }) => (
    <ObsidianWriteDetails details={item.details} compact={compact} />
  ),
  ha_call: ({ item }) => <HaCallCard item={item} />,
  credential_exec: ({ item }) => <CredentialExecCard item={item} />,
  tracker_write: ({ item, compact }) => (
    <TrackerWriteDetails details={item.details} compact={compact} />
  ),
  credential_browser_fill: renderGeneric,
  vault_login: renderGeneric,
  vault_card: renderGeneric,
  vault_identity: renderGeneric,
  site_access: renderGeneric,
  guard_update: renderGeneric,
};

export function ApprovalDetailsView({
  item,
  compact = false,
}: {
  readonly item: ActionItem;
  readonly compact?: boolean;
}) {
  return CARD_BY_KIND[item.kind]({ item, compact });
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
