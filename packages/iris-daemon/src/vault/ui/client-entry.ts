import * as dom from "./client-dom.ts";
import * as wa from "./client-webauthn.ts";

type Kind = "ok" | "err" | "info";
type Obj = object | null;
type Rec = wa.JsonRecord;
type Res = { readonly ok: boolean; readonly data: Rec };
type Urls = readonly [string, string];
type ActionFn = (btn: object, id: string) => Promise<void> | void;
type Timer = ReturnType<typeof setTimeout>;

const set = Reflect.set;
const get = Reflect.get;
let activeAbort = new AbortController();
let statusTimer: Timer | null = null;
const confirmArmed = new WeakMap<object, readonly [Timer, string]>();
const pendingLabel = new WeakMap<object, string>();

const APPROVAL_SEL =
  '#approve-btn,#approve-passkey-btn,[data-action="approve-request"],#deny-btn,[data-action="deny-request"],#approve-item-search,#approve-item-id,#approve-identity-id,#approve-grant-scope';
const ADMIN_URLS: Urls = ["/api/admin/auth/options", "/api/admin/auth/verify"];
const WA_ERR: Readonly<Record<string, readonly [string, "err" | "info"]>> = {
  InvalidStateError: ["Passkey already registered on this device.", "err"],
  SecurityError: ["Passkey origin mismatch (HTTPS Tailscale URL).", "err"],
  NotAllowedError: ["Passkey prompt cancelled.", "info"],
  AbortError: ["Passkey prompt cancelled.", "info"],
};
const DEL_CFG: Readonly<Record<string, string>> = {
  "revoke-grant": "/api/grants/|grants|Active Login Grants|login grant",
  "revoke-sync-token": "/api/sync-tokens/|sync|Sync Tokens|sync token",
  "delete-passkey": "/api/passkeys/|passkeys|Enrolled Passkeys|passkey",
};

const closest = (el: Obj, sel: string): Obj =>
  dom.asObj(dom.call(el, "closest", [sel]));
function styleBanner(el: object, msg: string, kind: Kind): void {
  set(el, "textContent", msg);
  dom.setHidden(el, msg === "");
  dom.toggleClass(el, "visible", msg !== "");
  dom.toggleClass(el, "err", kind === "err");
  dom.toggleClass(el, "ok", kind === "ok");
  dom.setAttr(el, "data-tone", msg !== "" && kind !== "info" ? kind : null);
}
function setBanner(msg: string, kind: Kind, ms: number): void {
  if (statusTimer !== null) globalThis.clearTimeout(statusTimer);
  statusTimer = null;
  const banner = wa.queryEl("#vault-status-banner");
  const legacy = wa.queryEl("#vault-status");
  const useBanner = banner !== null && (ms > 0 || legacy === null);
  const target = useBanner ? banner : legacy;
  if (target === null) return;
  if (useBanner) styleBanner(target, msg, kind);
  else wa.setStatus(msg, kind);
  if (ms === 0) return;
  statusTimer = globalThis.setTimeout(() => {
    if (useBanner) styleBanner(target, "", "info");
    else Object.assign(target, { textContent: "", className: "status" });
    statusTimer = null;
  }, ms);
}
export function showStatus(msg: string, isError = false): void {
  setBanner(msg, isError ? "err" : "ok", 4500);
}
function reportFlow(msg: string, kind: Kind = "info"): void {
  setBanner(msg, kind, 0);
}
function checkRes(res: Res, fb: string, toast = false): boolean {
  if (res.ok) return true;
  const msg = wa.strField(res.data, "error", fb);
  if (toast) showStatus(msg, true);
  else reportFlow(msg, "err");
  return false;
}
function setArmedState(btn: object, armed: boolean, text: string): void {
  set(btn, "textContent", text);
  dom.toggleClass(btn, "btn-confirming", armed);
  dom.setAttr(btn, "data-confirm-armed", armed ? "1" : "0");
}
export function armOrConfirm(btn: object, confirmLabel = "Confirm?"): boolean {
  if (dom.boolProp(btn, "disabled")) return false;
  const armed = confirmArmed.get(btn);
  if (armed === undefined) {
    const orig = dom.strProp(btn, "textContent").trim();
    setArmedState(btn, true, confirmLabel);
    const t = globalThis.setTimeout(() => {
      confirmArmed.delete(btn);
      setArmedState(btn, false, orig);
    }, 5000);
    confirmArmed.set(btn, [t, orig]);
    return false;
  }
  globalThis.clearTimeout(armed[0]);
  confirmArmed.delete(btn);
  pendingLabel.set(btn, armed[1]);
  setArmedState(btn, false, "Removing…");
  set(btn, "disabled", true);
  return true;
}
function disableApprovals(): void {
  for (const el of dom.queryAll(APPROVAL_SEL)) set(el, "disabled", true);
}
function isPopupContext(): boolean {
  const card = wa.queryEl("#approve-card");
  const isPop = card !== null && dom.readDataset(card, "popup") === "1";
  return isPop || Boolean(get(globalThis, "opener"));
}
function explainWebAuthn(error: unknown, fb: string): void {
  const m = error instanceof Error ? WA_ERR[error.name] : undefined;
  const msg = m ? m[0] : error instanceof Error ? error.message : fb;
  reportFlow(msg, m ? m[1] : "err");
}
async function handleEnrollPasskey(btn: object): Promise<void> {
  const isFirst = dom.readDataset(btn, "first") === "1";
  const tok = wa.readInputValue("#bootstrap-token");
  const boot = isFirst ? { bootstrapToken: tok } : {};
  const label = wa.readInputValue("#passkey-label") || "Passkey";
  reportFlow("Requesting passkey registration options...");
  const opt = await wa.postJson("/api/passkeys/register/options", boot);
  if (!checkRes(opt, "Failed to start passkey registration")) return;
  let created: { readonly encoded: Rec; readonly rpId: string };
  try {
    created = await wa.invokeWebAuthnCreate(opt.data["options"]);
  } catch (error) {
    explainWebAuthn(error, "Passkey creation failed");
    return;
  }
  const credId = wa.strField(created.encoded, "id");
  const cid = wa.strField(opt.data, "challengeId");
  const body = { challengeId: cid, label, response: created.encoded, ...boot };
  try {
    const res = await wa.postJson("/api/passkeys/register/verify", body);
    if (!checkRes(res, "Registration verification failed")) {
      await wa.signalUnknownPasskey(created.rpId, credId);
      return;
    }
    reportFlow("Passkey enrolled! Redirecting to dashboard...", "ok");
    wa.reloadPage("/");
  } catch {
    await wa.signalUnknownPasskey(created.rpId, credId);
    reportFlow("Network error while verifying passkey registration.", "err");
  }
}
async function runReauth(
  urls: Urls,
  body: Rec,
  onOk: () => void,
): Promise<void> {
  activeAbort.abort();
  activeAbort = new AbortController();
  const opt = await wa.postJson(urls[0], body);
  if (!checkRes(opt, "Failed to start passkey verification")) return;
  let asserted: { readonly encoded: Rec; readonly rpId: string };
  try {
    const raw = opt.data["options"];
    asserted = await wa.invokeWebAuthnGet(raw, activeAbort.signal);
  } catch (error) {
    explainWebAuthn(error, "Passkey prompt failed");
    return;
  }
  const enc = asserted.encoded;
  const payload = {
    challengeId: wa.strField(opt.data, "challengeId"),
    ...body,
    response: enc,
  };
  const res = await wa.postJson(urls[1], payload);
  if (res.ok) {
    onOk();
    return;
  }
  if (res.status === 404)
    await wa.signalUnknownPasskey(asserted.rpId, wa.strField(enc, "id"));
  checkRes(res, "Passkey verification failed");
}
async function handleApproveRequest(reqId: string): Promise<void> {
  const itemId = wa.readInputValue("#approve-item-id");
  if (itemId === "") {
    reportFlow("Select an item before approving.", "err");
    return;
  }
  const idRaw = wa.readInputValue("#approve-identity-id");
  const s = wa.readInputValue("#approve-grant-scope");
  const grantScope = s === "chat" || s === "30d" ? s : "once";
  const body = {
    itemId,
    identityItemId: idRaw === "" ? null : idRaw,
    rememberDays: grantScope === "30d" ? 30 : 0,
    grantScope,
  };
  const q = encodeURIComponent(reqId);
  const urls: Urls = [`/api/approve/${q}/options`, `/api/approve/${q}/verify`];
  reportFlow("Waiting for Touch ID / Face ID passkey confirmation...");
  await runReauth(urls, body, () => {
    const popup = isPopupContext();
    disableApprovals();
    dom.revealReturnRow();
    const okMsg = popup
      ? "Approved! Returning to Iris..."
      : "Approved! Iris now has a 10-minute zero-knowledge fill lease.";
    reportFlow(okMsg, "ok");
    if (popup) globalThis.setTimeout(dom.tryCloseOrReturn, 900);
  });
}
async function handleCreateSyncToken(): Promise<void> {
  const label = wa.readInputValue("#sync-token-label") || "MacBook";
  const res = await wa.postJson("/api/sync-tokens", { label });
  if (!checkRes(res, "Failed to create sync token", true)) return;
  dom.setText(wa.queryEl("#new-sync-token"), wa.strField(res.data, "token"));
  const row = wa.queryEl("#new-sync-token-row");
  if (row !== null) {
    dom.setHidden(row, false);
    dom.toggleClass(row, "visible", true);
  }
  showStatus(
    "Sync token created (shown once below). Click Copy, then run `iris-vault-sync init-token` on your MacBook.",
  );
}
function syncCounts(cfg: readonly string[], n: string, sec: Obj): void {
  const key = cfg[1] ?? "";
  const metric = cfg[2] ?? "";
  for (const el of dom.queryAll(`[data-count-for="${key}"], #${key}-count`))
    set(el, "textContent", n);
  const tabs = dom.queryAll(`a[href="#${key}"], [data-tab="${key}"]`);
  for (const el of [...tabs, ...dom.queryAll("h2, h3", sec)]) {
    const t = dom.strProp(el, "textContent");
    if (/\(\d+\)/u.test(t))
      set(el, "textContent", t.replace(/\(\d+\)/u, `(${n})`));
  }
  for (const box of dom.queryAll(".metric-box")) {
    const lbl = dom.queryAll(".metric-label", box)[0] ?? null;
    if (dom.strProp(lbl, "textContent").trim() === metric)
      dom.setText(dom.queryAll(".metric-val", box)[0] ?? null, n);
  }
}
function pruneTableRow(btn: object, cfg: readonly string[]): void {
  const key = cfg[1] ?? "";
  const noun = cfg[3] ?? "item";
  const row = closest(btn, "tr");
  const tbody = closest(row, "tbody");
  const wrap = closest(row, ".table-wrap") ?? closest(row, "table");
  dom.call(row, "remove");
  const rem = tbody === null ? 0 : dom.queryAll("tr", tbody).length;
  syncCounts(cfg, String(rem), closest(tbody, "section"));
  if (key === "passkeys" && tbody !== null && rem <= 1) {
    for (const b of dom.queryAll('[data-action="delete-passkey"]', tbody))
      dom.call(b, "remove");
  }
  if (rem === 0 && wrap !== null) {
    const p = dom.asObj(dom.call(wa.getDomDoc(), "createElement", ["p"]));
    if (p !== null) {
      set(p, "className", "muted");
      set(p, "textContent", `No active ${noun}s.`);
      dom.call(wrap, "replaceWith", [p]);
    }
  }
}
async function deleteRow(btn: object, id: string, act: string): Promise<void> {
  const raw = DEL_CFG[act];
  if (raw === undefined || !armOrConfirm(btn, "Confirm?")) return;
  const cfg = raw.split("|");
  const prefix = cfg[0] ?? "";
  const noun = cfg[3] ?? "item";
  const url = `${prefix}${encodeURIComponent(id)}`;
  let ok: boolean;
  try {
    const res = await fetch(url, {
      method: "DELETE",
      signal: AbortSignal.timeout(15_000),
    });
    ok = res.ok;
  } catch {
    ok = false;
  }
  if (!ok) {
    set(btn, "disabled", false);
    const orig = pendingLabel.get(btn);
    if (orig !== undefined) {
      set(btn, "textContent", orig);
      pendingLabel.delete(btn);
    }
    showStatus(`Failed to remove ${noun}.`, true);
    return;
  }
  pruneTableRow(btn, cfg);
  showStatus(`${act === "delete-passkey" ? "Removed" : "Revoked"} ${noun}.`);
}
async function handleTogglePolicy(btn: object, id: string): Promise<void> {
  if (dom.boolProp(btn, "disabled")) return;
  const policy = dom.readDataset(btn, "next") === "deny" ? "deny" : "ask";
  const url = `/api/items/${encodeURIComponent(id)}/policy`;
  set(btn, "disabled", true);
  const res = await wa.postJson(url, { policy });
  set(btn, "disabled", false);
  if (!checkRes(res, "Failed to update policy", true)) return;
  const denied = policy === "deny";
  const ds = dom.asObj(get(btn, "dataset"));
  if (ds !== null) set(ds, "next", denied ? "ask" : "deny");
  dom.toggleClass(btn, "btn-danger", denied);
  set(btn, "textContent", denied ? "Denied (Unblock)" : "Ask (Deny)");
  for (const b of dom.queryAll("[data-policy-badge]", closest(btn, "tr"))) {
    set(b, "textContent", policy);
    dom.toggleClass(b, "badge-card", denied);
  }
  const msg = denied
    ? "Item blocked from Iris Vault."
    : "Item set to ask before filling.";
  showStatus(msg);
}
async function handleDenyRequest(btn: object): Promise<void> {
  const q = encodeURIComponent(dom.readDataset(btn, "requestId"));
  const res = await wa.postJson(`/api/approve/${q}/deny`, {});
  if (!checkRes(res, "Failed to deny")) return;
  disableApprovals();
  if (!isPopupContext()) {
    wa.reloadPage();
    return;
  }
  dom.revealReturnRow();
  reportFlow("Request denied. Returning to Iris...", "info");
  globalThis.setTimeout(dom.tryCloseOrReturn, 600);
}
const ACTIONS: Readonly<Record<string, ActionFn>> = {
  "enroll-passkey": (btn) => handleEnrollPasskey(btn),
  "approve-request": (btn) =>
    handleApproveRequest(dom.readDataset(btn, "requestId")),
  "deny-request": (btn) => handleDenyRequest(btn),
  "close-popup": () => {
    dom.tryCloseOrReturn();
  },
  "toggle-policy": (btn, id) => handleTogglePolicy(btn, id),
  "create-sync-token": () => handleCreateSyncToken(),
  "admin-unlock": () => {
    reportFlow("Verifying passkey to unlock admin controls...");
    return runReauth(ADMIN_URLS, {}, () => {
      wa.reloadPage();
    });
  },
};
export async function handleActionClick(btn: object): Promise<void> {
  const action = dom.readDataset(btn, "action");
  const id = dom.readDataset(btn, "id");
  await (action in DEL_CFG
    ? deleteRow(btn, id, action)
    : ACTIONS[action]?.(btn, id));
}
async function gateEnrollButton(): Promise<void> {
  const btn = wa.queryEl("#enroll-passkey-btn");
  if (btn === null) return;
  const { supported, caps } = await wa.readPasskeyCapabilities();
  const hasCaps =
    caps === null ||
    (caps["passkeyPlatformAuthenticator"] === true &&
      caps["conditionalGet"] === true);
  if (supported && hasCaps) return;
  set(btn, "disabled", true);
  const msg = supported
    ? "Platform passkeys are unavailable on this browser; open in Safari or Chrome on macOS/iOS."
    : "WebAuthn Passkeys are not supported in this browser.";
  reportFlow(msg, "err");
}
export function startCountdown(): void {
  const host = wa.queryEl("[data-expires-at]");
  const el = wa.queryEl("#ttl-countdown");
  if (host === null || el === null) return;
  const targetMs = Date.parse(dom.readDataset(host, "expiresAt"));
  if (Number.isNaN(targetMs)) return;
  let timerId: ReturnType<typeof setInterval> | null = null;
  const tick = (): void => {
    const rem = Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
    if (rem <= 0) {
      if (timerId !== null) globalThis.clearInterval(timerId);
      timerId = null;
      set(el, "textContent", "Expired — start a new request from Iris");
      disableApprovals();
      return;
    }
    const mm = String(Math.floor(rem / 60));
    const ss = String(rem % 60).padStart(2, "0");
    set(el, "textContent", `Expires in ${mm}:${ss}`);
  };
  tick();
  if (targetMs > Date.now()) timerId = globalThis.setInterval(tick, 1000);
}
async function initPage(): Promise<void> {
  dom.initThemeToggle();
  dom.formatLocalTimes();
  await gateEnrollButton();
  startCountdown();
  const doc = wa.getDomDoc();
  if (doc === null) return;
  dom.bindCopyHandlers(doc);
  dom.bindItemSearch();
  dom.bindApproveItemPicker();
  dom.on(doc, "click", (ev) => {
    const t = dom.asObj(get(dom.asObj(ev) ?? {}, "target"));
    const btn = closest(t, "[data-action]");
    if (btn !== null) void handleActionClick(btn);
  });
}
if (wa.getDomDoc() !== null) void initPage();
