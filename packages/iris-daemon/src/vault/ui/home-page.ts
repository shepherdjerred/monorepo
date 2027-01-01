import type {
  DomainGrant,
  StoredPasskey,
  SyncTokenRecord,
  VaultApprovalRequest,
  VaultAuditEntry,
  VaultItemSummary,
} from "#src/vault/types.ts";
import { escapeHtml } from "@shepherdjerred/text";
import { renderVaultPage } from "./layout.ts";

const FALLBACK_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

const FALLBACK_DATETIME_FMT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

function formatFallbackTimestamp(iso: string, includeTime = false): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return includeTime
    ? `${FALLBACK_DATETIME_FMT.format(parsed)} UTC`
    : FALLBACK_DATE_FMT.format(parsed);
}

function renderLocalTime(iso: string, includeTime = false): string {
  return `<time datetime="${escapeHtml(iso)}" data-local-time="true">${escapeHtml(formatFallbackTimestamp(iso, includeTime))}</time>`;
}

function renderPendingSection(
  pending: readonly VaultApprovalRequest[],
): string {
  if (pending.length === 0) return "";
  const rows = pending
    .map(
      (r) => `<div class="row pending-item">
        <div>
          <span class="badge ${r.kind === "card" ? "badge-card" : "badge-login"}">${escapeHtml(r.kind.toUpperCase())}</span>
          <strong>${escapeHtml(r.domain)}</strong>
          <div class="muted">${escapeHtml(r.reason)}</div>
        </div>
        <a class="btn btn-primary btn-sm" href="/approve/${escapeHtml(r.id)}">Review &amp; Approve</a>
      </div>`,
    )
    .join("");
  return `<section id="pending" class="card stack">
    <h2>Pending Requests (${String(pending.length)})</h2>
    ${rows}
  </section>`;
}

export function renderSetupPage(options: {
  readonly passkeys: readonly StoredPasskey[];
  readonly adminUnlocked: boolean;
  readonly irisUrl?: string | undefined;
}): string {
  const isFirst = options.passkeys.length === 0;
  const bootstrapInput = isFirst
    ? `<div>
        <label for="bootstrap-token">One-Time Bootstrap Token (from <code>sudo install-iris-vault.sh</code>)</label>
        <input id="bootstrap-token" type="password" autocomplete="off" placeholder="iv_boot_..." />
      </div>`
    : options.adminUnlocked
      ? `<p class="muted">Admin session unlocked — you can enroll an additional passkey (e.g. YubiKey or second device).</p>`
      : `<div class="row">
          <p class="muted" style="margin:0">Unlock with an existing passkey first to enroll another passkey.</p>
          <button type="button" class="btn btn-primary" data-action="admin-unlock">Unlock with Passkey</button>
        </div>`;

  const pkRows = options.passkeys
    .map(
      (pk) => `<tr>
        <td>${escapeHtml(pk.label)}</td>
        <td class="mono">${escapeHtml(pk.deviceType)}${pk.backedUp ? " · synced" : ""}</td>
        <td class="muted">${renderLocalTime(pk.lastUsedAt ?? pk.createdAt)}</td>
        <td>${
          options.adminUnlocked && options.passkeys.length > 1
            ? `<button type="button" class="btn btn-sm btn-danger" data-action="delete-passkey" data-delete-passkey="${escapeHtml(pk.id)}" data-id="${escapeHtml(pk.id)}" data-confirm-armed="0" data-confirm-label="Confirm remove">Remove</button>`
            : ""
        }</td>
      </tr>`,
    )
    .join("");

  const canEnroll = isFirst || options.adminUnlocked;
  const bodyHtml = `
    <section class="card stack">
      <h2>${isFirst ? "Enroll Your First Passkey" : "Passkeys"}</h2>
      <p class="muted">Use Touch ID, Face ID (iCloud Keychain), or a YubiKey. Passkeys authorize every credential and credit-card fill request from Iris.</p>
      ${bootstrapInput}
      ${
        canEnroll
          ? `<div>
              <label for="passkey-label">Passkey Label</label>
              <input id="passkey-label" type="text" autocomplete="off" placeholder="e.g. MacBook Touch ID or iPhone Face ID" />
            </div>
            <div class="row">
              <button type="button" id="enroll-passkey-btn" class="btn btn-primary" data-action="enroll-passkey" data-first="${isFirst ? "1" : "0"}">Create Passkey</button>
            </div>`
          : ""
      }
      <div id="vault-status" class="status" role="status"></div>
    </section>
    ${
      options.passkeys.length > 0
        ? `<section class="card">
            <h2>Enrolled Passkeys (${String(options.passkeys.length)})</h2>
            <div class="table-wrap" tabindex="0" role="region" aria-label="Enrolled passkeys">
              <table>
                <thead><tr><th>Label</th><th>Type</th><th>Last Used</th><th></th></tr></thead>
                <tbody>${pkRows}</tbody>
              </table>
            </div>
          </section>`
        : ""
    }`;

  return renderVaultPage({
    title: "Passkey Setup",
    activeNav: "passkeys",
    bodyHtml,
    irisUrl: options.irisUrl,
  });
}

export function renderHomePage(options: {
  readonly passkeys: readonly StoredPasskey[];
  readonly adminUnlocked: boolean;
  readonly pending: readonly VaultApprovalRequest[];
  readonly items: readonly VaultItemSummary[];
  readonly grants: readonly DomainGrant[];
  readonly syncTokens: readonly SyncTokenRecord[];
  readonly audit: readonly VaultAuditEntry[];
  readonly irisUrl?: string | undefined;
}): string {
  if (options.passkeys.length === 0) {
    return renderSetupPage({
      passkeys: [],
      adminUnlocked: false,
      irisUrl: options.irisUrl,
    });
  }

  const pendingHtml = renderPendingSection(options.pending);
  const unlockBanner = options.adminUnlocked
    ? `<span class="badge badge-ok">Admin Unlocked</span>`
    : `<button type="button" class="btn btn-primary btn-sm" data-action="admin-unlock">Unlock Admin Controls with Passkey</button>`;

  const grantRows = options.grants
    .map(
      (g) => `<tr>
        <td><strong>${escapeHtml(g.domain)}</strong></td>
        <td><span class="badge ${g.scope === "chat" ? "badge-login" : ""}">${g.scope === "chat" ? `Chat (${escapeHtml(g.chatSessionId ?? "")})` : "All chats (30d)"}</span></td>
        <td>${escapeHtml(g.title)} <span class="muted">${escapeHtml(g.hint)}</span></td>
        <td class="muted">${renderLocalTime(g.expiresAt)}</td>
        <td>${options.adminUnlocked ? `<button type="button" class="btn btn-sm btn-danger" data-action="revoke-grant" data-revoke-grant="${escapeHtml(g.id)}" data-id="${escapeHtml(g.id)}" data-confirm-armed="0" data-confirm-label="Confirm revoke">Revoke</button>` : ""}</td>
      </tr>`,
    )
    .join("");

  const itemRows = options.items
    .map(
      (it) => `<tr>
        <td><span class="badge">${escapeHtml(it.kind)}</span></td>
        <td><strong>${escapeHtml(it.title)}</strong><div class="muted">${escapeHtml(it.hint)}</div></td>
        <td class="mono">${escapeHtml(it.domains.join(", "))}</td>
        <td>${
          options.adminUnlocked
            ? `<button type="button" class="btn btn-sm ${it.policy === "deny" ? "btn-danger" : ""}" data-action="toggle-policy" data-id="${escapeHtml(it.id)}" data-next="${it.policy === "deny" ? "ask" : "deny"}">${it.policy === "deny" ? "Denied (Unblock)" : "Ask (Deny)"}</button>`
            : `<span class="badge">${escapeHtml(it.policy)}</span>`
        }</td>
      </tr>`,
    )
    .join("");

  const tokenRows = options.syncTokens
    .filter((t) => t.revokedAt === null)
    .map(
      (t) => `<tr>
        <td>${escapeHtml(t.label)}</td>
        <td class="muted">${t.lastUsedAt === null ? "Never used" : renderLocalTime(t.lastUsedAt)}</td>
        <td>${options.adminUnlocked ? `<button type="button" class="btn btn-sm btn-danger" data-action="revoke-sync-token" data-revoke-token="${escapeHtml(t.id)}" data-id="${escapeHtml(t.id)}" data-confirm-armed="0" data-confirm-label="Confirm revoke">Revoke</button>` : ""}</td>
      </tr>`,
    )
    .join("");

  const auditRows = options.audit
    .slice(0, 25)
    .map(
      (a) => `<tr>
        <td class="muted mono">${renderLocalTime(a.timestamp, true)}</td>
        <td><span class="badge">${escapeHtml(a.action)}</span></td>
        <td class="mono">${escapeHtml(a.domain ?? "-")}</td>
        <td class="muted">${escapeHtml(a.field ?? a.detail)}</td>
      </tr>`,
    )
    .join("");

  const bodyHtml = `
    <nav class="jump-bar" aria-label="Vault sections">
      ${options.pending.length > 0 ? `<a class="jump-link" href="#pending">Pending (${String(options.pending.length)})</a>` : ""}
      <a class="jump-link" href="#grants">Remembered Logins (${String(options.grants.length)})</a>
      <a class="jump-link" href="#items">Synced Items (${String(options.items.length)})</a>
      <a class="jump-link" href="#sync">Sync Tokens</a>
      <a class="jump-link" href="#audit">Audit Log</a>
    </nav>
    <div id="vault-status" class="status" role="status" style="margin-bottom:14px"></div>
    ${pendingHtml}
    <section id="controls" class="card stack">
      <div class="card-head">
        <h2>Vault Overview</h2>
        ${unlockBanner}
      </div>
      <div class="metric-grid">
        <div class="metric-box"><div class="metric-label">Synced Items</div><div class="metric-val">${String(options.items.length)}</div></div>
        <div class="metric-box"><div class="metric-label">Enrolled Passkeys</div><div class="metric-val">${String(options.passkeys.length)}</div></div>
        <div class="metric-box"><div class="metric-label">Active Login Grants</div><div class="metric-val">${String(options.grants.length)}</div></div>
        <div class="metric-box"><div class="metric-label">Pending Requests</div><div class="metric-val">${String(options.pending.length)}</div></div>
      </div>
      ${
        options.adminUnlocked
          ? `<div class="row">
              <input id="sync-token-label" class="input-compact" type="text" placeholder="Sync token label (e.g. MacBook)" />
              <button type="button" class="btn btn-primary btn-sm" data-action="create-sync-token">Create MacBook Sync Token</button>
            </div>
            <div id="new-sync-token-row" class="token-row">
              <code id="new-sync-token" class="mono token-code"></code>
              <span class="copy-wrap">
                <button type="button" class="btn btn-sm copy-btn" command="--copy" commandfor="new-sync-token" aria-label="Copy sync token">Copy</button>
                <span class="copy-tip" role="status"></span>
              </span>
            </div>`
          : ""
      }
    </section>
    <section id="grants" class="card">
      <h2>Remembered Logins (Per-Chat &amp; 30-Day Grants)</h2>
      ${options.grants.length === 0 ? `<p class="muted">No active login grants. Credit cards are never remembered.</p>` : `<div class="table-wrap" tabindex="0" role="region" aria-label="Remembered logins"><table><thead><tr><th>Domain</th><th>Scope</th><th>Account</th><th>Expires</th><th></th></tr></thead><tbody>${grantRows}</tbody></table></div>`}
    </section>
    <section id="items" class="card stack">
      <div class="card-head">
        <h2>Synced Vault Items (<span id="vault-items-count">${String(options.items.length)}</span>)</h2>
        ${options.items.length > 0 ? `<input id="vault-item-search" class="input-compact" type="search" placeholder="Filter by title, domain, or kind..." aria-label="Filter synced vault items" />` : ""}
      </div>
      ${options.items.length === 0 ? `<p class="muted">No items synced yet. Create a sync token above and run <code>iris-vault-sync</code> on your MacBook.</p>` : `<div class="table-wrap" tabindex="0" role="region" aria-label="Synced vault items"><table id="vault-items-table"><thead><tr><th>Kind</th><th>Item</th><th>Domains</th><th>Policy</th></tr></thead><tbody>${itemRows}</tbody></table></div>`}
    </section>
    <section id="sync" class="card">
      <h2>Sync Tokens</h2>
      ${tokenRows.length === 0 ? `<p class="muted">No active sync tokens.</p>` : `<div class="table-wrap" tabindex="0" role="region" aria-label="Sync tokens"><table><thead><tr><th>Label</th><th>Last Used</th><th></th></tr></thead><tbody>${tokenRows}</tbody></table></div>`}
    </section>
    <section id="audit" class="card">
      <h2>Recent Audit Log</h2>
      ${options.audit.length === 0 ? `<p class="muted">No events recorded yet.</p>` : `<div class="table-wrap" tabindex="0" role="region" aria-label="Recent audit log"><table><thead><tr><th>Time</th><th>Action</th><th>Domain</th><th>Detail</th></tr></thead><tbody>${auditRows}</tbody></table></div>`}
    </section>`;

  return renderVaultPage({
    title: "Dashboard",
    activeNav: "dashboard",
    bodyHtml,
    irisUrl: options.irisUrl,
  });
}
