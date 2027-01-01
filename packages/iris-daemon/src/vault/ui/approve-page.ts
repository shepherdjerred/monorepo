import type {
  VaultApprovalRequest,
  VaultItemSummary,
} from "#src/vault/types.ts";
import { escapeHtml } from "@shepherdjerred/text";
import { renderVaultPage } from "./layout.ts";

const NATIVE_SELECT_BUTTON = `<button type="button"><selectedcontent></selectedcontent></button>`;

function badgeMetaForRequest(request: VaultApprovalRequest): {
  readonly cls: string;
  readonly label: string;
  readonly noun: string;
} {
  if (request.kind === "card") {
    return {
      cls: "badge-card",
      label: request.includeIdentity
        ? "CREDIT CARD + SHIPPING ADDRESS"
        : "CREDIT CARD",
      noun: "a credit card",
    };
  }
  if (request.kind === "login") {
    return { cls: "badge-login", label: "WEBSITE LOGIN", noun: "a login" };
  }
  return {
    cls: "badge-login",
    label: "CONTACT & ADDRESS",
    noun: "your contact details",
  };
}

function formatOptionLabel(
  item: VaultItemSummary,
  showDomains: boolean,
): string {
  const base = `${item.title} — ${item.hint}${item.hasTotp ? " (TOTP)" : ""}`;
  if (!showDomains || item.domains.length === 0) return base;
  return `${base} [${item.domains.slice(0, 2).join(", ")}]`;
}

function renderItemOption(
  item: VaultItemSummary,
  crossDomain: boolean,
): string {
  const searchKey = `${item.title} ${item.hint} ${item.domains.join(" ")}`
    .trim()
    .toLowerCase();
  const domainsText = item.domains.join(", ");
  return `<option value="${escapeHtml(item.id)}" data-cross-domain="${crossDomain ? "1" : "0"}" data-domains="${escapeHtml(domainsText)}" data-search="${escapeHtml(searchKey)}">${escapeHtml(formatOptionLabel(item, crossDomain))}</option>`;
}

function renderLoginSelectOptions(
  domain: string,
  candidates: readonly VaultItemSummary[],
  allItems: readonly VaultItemSummary[],
): string {
  const matchedIds = new Set(candidates.map((c) => c.id));
  const others = allItems.filter((item) => !matchedIds.has(item.id));
  if (candidates.length === 0) {
    return `<option value="" data-cross-domain="0" data-domains="" data-search="">— Select any synced login (${String(allItems.length)}) —</option>
      <optgroup label="All synced logins (${String(allItems.length)}) — cross-domain override">
        ${allItems.map((item) => renderItemOption(item, true)).join("")}
      </optgroup>`;
  }
  const matchedGroup = `<optgroup label="Matched for ${escapeHtml(domain)} (${String(candidates.length)})">
    ${candidates.map((item) => renderItemOption(item, false)).join("")}
  </optgroup>`;
  if (others.length === 0) return matchedGroup;
  return `${matchedGroup}
    <optgroup label="All other synced logins (${String(others.length)}) — override">
      ${others.map((item) => renderItemOption(item, true)).join("")}
    </optgroup>`;
}

function renderGrantScopeControl(request: VaultApprovalRequest): string {
  if (request.kind !== "login") {
    return `<p class="muted" style="margin:0">Credit cards and identities always require a fresh passkey approval per request (max 2 fills per field).</p>`;
  }
  const hasChatScope = request.chatSessionId !== null;
  const chatOption = hasChatScope
    ? `<option value="chat" selected>This chat only (24 hours on ${escapeHtml(request.domain)})</option>`
    : "";
  return `<div>
    <label for="approve-grant-scope">Approval Scope</label>
    <select id="approve-grant-scope" name="grantScope" class="iris-native-select">
      ${NATIVE_SELECT_BUTTON}
      ${chatOption}
      <option value="once"${hasChatScope ? "" : " selected"}>This tab only (one-time 10-minute lease)</option>
      <option value="30d">All chats on ${escapeHtml(request.domain)} (30 days)</option>
    </select>
    <p id="approve-cross-domain-note" class="cross-domain-note" hidden></p>
  </div>`;
}

function renderApprovalForm(options: {
  readonly request: VaultApprovalRequest;
  readonly candidates: readonly VaultItemSummary[];
  readonly allItems: readonly VaultItemSummary[];
  readonly identities: readonly VaultItemSummary[];
}): string {
  const { request, candidates, allItems, identities } = options;
  const selectablePool = request.kind === "login" ? allItems : candidates;
  if (selectablePool.length === 0) {
    return `<p class="status visible err">No synced ${escapeHtml(request.kind)} items are in Iris Vault yet. Run <code>iris-vault-sync</code> on your MacBook or unblock items on the Dashboard.</p>
      <div class="row" style="margin-top:8px">
        <button type="button" class="btn btn-danger" data-action="deny-request" data-request-id="${escapeHtml(request.id)}">Deny</button>
      </div>`;
  }

  const noDirectMatchNotice =
    request.kind === "login" && candidates.length === 0
      ? `<p class="status visible warn">No login automatically matched <strong>${escapeHtml(request.domain)}</strong>. Search and pick any of your ${String(allItems.length)} synced logins below to override, or if it wasn't synced (e.g. financial deny-list or another 1Password vault), re-run <code>iris-vault-sync sync --allow-domain ${escapeHtml(request.domain)}</code> on your MacBook.</p>`
      : "";

  const selectHtml =
    request.kind === "login"
      ? renderLoginSelectOptions(request.domain, candidates, allItems)
      : candidates.map((item) => renderItemOption(item, false)).join("");

  const searchBox =
    request.kind === "login" && allItems.length > 1
      ? `<div>
          <div class="picker-head">
            <label for="approve-item-search">Search synced logins (override)</label>
            <span class="muted" id="approve-item-count">${String(allItems.length)} available</span>
          </div>
          <input id="approve-item-search" type="search" placeholder="Filter by title, username, or domain…" autocomplete="off" />
        </div>`
      : "";

  const showIdentity =
    request.kind === "card" && request.includeIdentity && identities.length > 0;
  const identityPicker = showIdentity
    ? `<div>
        <label for="approve-identity-id">Shipping / Billing Address</label>
        <select id="approve-identity-id" name="identityItemId" class="iris-native-select">
          ${NATIVE_SELECT_BUTTON}
          <option value="">None (card only)</option>
          ${identities
            .map(
              (id, idx) =>
                `<option value="${escapeHtml(id.id)}"${idx === 0 ? " selected" : ""}>${escapeHtml(id.title)} — ${escapeHtml(id.hint)}</option>`,
            )
            .join("")}
        </select>
      </div>`
    : "";

  const rememberBlock = renderGrantScopeControl(request);

  const label =
    request.kind === "card"
      ? "Select Payment Card"
      : request.kind === "login" && candidates.length === 0
        ? "Override: Select Any Synced Login"
        : "Select Account";

  return `${noDirectMatchNotice}
    ${searchBox}
    <div>
      <label for="approve-item-id">${label}</label>
      <select id="approve-item-id" name="itemId" class="iris-native-select" data-target-domain="${escapeHtml(request.domain)}">
        ${NATIVE_SELECT_BUTTON}
        ${selectHtml}
      </select>
      <p id="approve-item-empty" class="muted empty-filter-note" role="status" hidden>No vault items match that filter.</p>
    </div>
    <div id="approve-override-warn" class="status warn" role="alert"></div>
    ${identityPicker}
    ${rememberBlock}
    <div class="row" style="margin-top:8px">
      <button type="button" id="approve-passkey-btn" class="btn btn-primary" data-action="approve-request" data-request-id="${escapeHtml(request.id)}">Approve with Passkey</button>
      <button type="button" class="btn btn-danger" data-action="deny-request" data-request-id="${escapeHtml(request.id)}">Deny</button>
    </div>`;
}

export function renderApprovePage(options: {
  readonly request: VaultApprovalRequest;
  readonly candidates: readonly VaultItemSummary[];
  readonly allItems?: readonly VaultItemSummary[] | undefined;
  readonly identities: readonly VaultItemSummary[];
  readonly irisUrl?: string | undefined;
  readonly popupMode?: boolean | undefined;
}): string {
  const { request, candidates, identities, irisUrl, popupMode } = options;
  const allItems = options.allItems ?? candidates;
  const returnAction =
    popupMode === true
      ? `<button type="button" class="btn btn-primary" data-action="close-popup">Return to Iris</button>`
      : irisUrl !== undefined && irisUrl.length > 0
        ? `<a class="btn btn-primary" href="${escapeHtml(irisUrl)}">← Return to Iris</a>`
        : `<a class="btn" href="/">Back to Dashboard</a>`;

  if (request.status !== "pending") {
    const bodyHtml = `
      <section class="card stack">
        <h2>Request ${escapeHtml(request.status.toUpperCase())}</h2>
        <p class="muted">Target: <span class="mono">${escapeHtml(request.topUrl)}</span></p>
        <p class="muted">Reason: ${escapeHtml(request.reason)}</p>
        <div class="row">${returnAction}<a class="btn" href="/">Vault Dashboard</a></div>
      </section>`;
    return renderVaultPage({
      title: `Request ${request.status}`,
      activeNav: "approve",
      bodyHtml,
      irisUrl,
      popupMode,
    });
  }

  const meta = badgeMetaForRequest(request);
  const formHtml = renderApprovalForm({
    request,
    candidates,
    allItems,
    identities,
  });
  const bodyHtml = `
    <section class="card stack" id="approve-card" data-expires-at="${escapeHtml(request.expiresAt)}" data-popup="${popupMode === true ? "1" : "0"}" data-iris-url="${escapeHtml(irisUrl ?? "")}">
      <div class="row row-between">
        <span class="badge ${meta.cls}">${meta.label}</span>
        <span class="muted mono" id="ttl-countdown">Expires ${escapeHtml(request.expiresAt.slice(11, 19))} UTC</span>
      </div>
      <h2 style="margin:0">Iris wants to fill ${meta.noun} on <code>${escapeHtml(request.domain)}</code></h2>
      <div class="muted"><strong>Reason:</strong> ${escapeHtml(request.reason)}</div>
      <div class="muted"><strong>Exact URL:</strong> <span class="mono">${escapeHtml(request.topUrl)}</span></div>
      <div class="muted">Secrets are injected directly into the browser by CDP — Iris never sees the plaintext password, TOTP code, card number, or CVV.</div>
      ${formHtml}
      <div id="vault-status" class="status" role="status"></div>
      <div id="approve-return-row" class="row" style="display:none">${returnAction}</div>
    </section>`;

  return renderVaultPage({
    title: `Approve ${request.domain}`,
    activeNav: "approve",
    bodyHtml,
    irisUrl,
    popupMode,
  });
}
