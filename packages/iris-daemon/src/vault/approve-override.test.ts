import { describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { createVaultWebApp } from "#src/vault/routes-api.ts";
import {
  resolveLeaseField,
  slotsForApprovedItems,
} from "#src/vault/resolve-field.ts";
import { VaultStore } from "#src/vault/store.ts";
import {
  bindApproveItemPicker,
  formatLocalTimes,
  initThemeToggle,
  syncOverrideWarning,
  tryCloseOrReturn,
} from "#src/vault/ui/client-dom.ts";
import {
  armOrConfirm,
  handleActionClick,
  showStatus,
  startCountdown,
} from "#src/vault/ui/client-entry.ts";

describe("iris-vault arbitrary login override", () => {
  it("renders searchable override picker when no login matches target domain and allows cross-domain approval", async () => {
    const store = await VaultStore.open(":memory:", randomBytes(32));
    try {
      store.upsertSyncedItems([
        {
          id: "login-acme",
          kind: "login",
          title: "Acme Portal",
          domains: ["acme.example.org"],
          hint: "je***@example.com",
          tags: [],
          opUpdatedAt: "2026-12-26T00:00:00.000Z",
          payload: {
            kind: "login",
            username: "jerred@example.com",
            password: "correct-horse-battery-staple",
            urls: ["https://acme.example.org/login"],
          },
        },
        {
          id: "login-denied",
          kind: "login",
          title: "Denied Login",
          domains: ["blocked.example.org"],
          hint: "no***@example.com",
          tags: [],
          opUpdatedAt: "2026-12-26T00:00:00.000Z",
          payload: {
            kind: "login",
            username: "nobody",
            password: "secret",
            urls: ["https://blocked.example.org"],
          },
        },
      ]);
      store.setItemPolicy("login-denied", "deny");

      const req = store.createOrReuseRequest({
        sessionId: "sess-portal1",
        tabId: "tab-portal1",
        kind: "login",
        includeIdentity: false,
        topUrl: "https://portal.example.com/auth/signin",
        topOrigin: "https://portal.example.com",
        domain: "example.com",
        reason: "Check statements",
      });

      const app = createVaultWebApp({
        store,
        webauthn: {
          rpID: "jobs.tailnet-1a49.ts.net",
          rpName: "Iris Vault",
          expectedOrigin: "https://jobs.tailnet-1a49.ts.net:8445",
          operatorLogin: "operator@example.com",
        },
        requireTailscaleHeader: false,
      });

      const res = await app.request(`/approve/${req.id}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('id="approve-item-id"');
      expect(html).toContain("Acme Portal");
      expect(html).toContain('data-cross-domain="1"');
      expect(html).toContain("Approve with Passkey");
      expect(html).not.toContain("Denied Login");

      const rec = store.getDecryptedItem("login-acme");
      expect(rec).not.toBeNull();
      if (rec === null) return;
      const approved = store.approveRequest({
        requestId: req.id,
        itemId: rec.summary.id,
        fields: slotsForApprovedItems(rec.payload),
        auditNote: "override=cross_domain",
      });
      const resolved = resolveLeaseField({
        store,
        input: {
          leaseId: approved.lease.id,
          tabId: "tab-portal1",
          sessionId: "sess-portal1",
          currentTopUrl: "https://portal.example.com/auth/signin",
          currentFrameUrl: "https://portal.example.com/auth/signin",
          field: "password",
          elementMeta: {
            tagName: "INPUT",
            inputType: "password",
            autocomplete: "current-password",
            name: "password",
            id: "password",
            ariaLabel: "Password",
            placeholder: "",
            inputMode: "",
            formMethod: "post",
            formAction: "",
          },
        },
      });
      expect(resolved.value).toBe("correct-horse-battery-staple");
      expect(resolved.sensitive).toBe(true);

      const audit = store.listAudit(5);
      expect(
        audit.some(
          (entry) =>
            entry.action === "request_approved" &&
            entry.detail.includes("override=cross_domain"),
        ),
      ).toBe(true);
    } finally {
      store.close();
    }
  });

  it("scopes chat login grants strictly to the originating Iris chat session", async () => {
    const store = await VaultStore.open(":memory:", randomBytes(32));
    try {
      store.upsertSyncedItems([
        {
          id: "login-shop",
          kind: "login",
          title: "Shop Account",
          domains: ["shop.example.com"],
          hint: "je***@example.com",
          tags: [],
          opUpdatedAt: "2026-12-26T00:00:00.000Z",
          payload: {
            kind: "login",
            username: "jerred@example.com",
            password: "shop-password",
            urls: ["https://shop.example.com/login"],
          },
        },
      ]);

      const req = store.createOrReuseRequest({
        sessionId: "browser-ses-1",
        chatSessionId: "topic-chat-a",
        tabId: "tab-1",
        kind: "login",
        includeIdentity: false,
        topUrl: "https://shop.example.com/login",
        topOrigin: "https://shop.example.com",
        domain: "shop.example.com",
        reason: "Check order",
      });

      const app = createVaultWebApp({
        store,
        webauthn: {
          rpID: "jobs.tailnet-1a49.ts.net",
          rpName: "Iris Vault",
          expectedOrigin: "https://jobs.tailnet-1a49.ts.net:8445",
          operatorLogin: "operator@example.com",
        },
        requireTailscaleHeader: false,
      });

      const page = await app.request(`/approve/${req.id}`);
      const html = await page.text();
      expect(html).toContain('id="approve-grant-scope"');
      expect(html).toContain('id="approve-item-empty"');
      expect(html).toContain('id="approve-cross-domain-note"');
      expect(html).toContain("iris-native-select");
      expect(html).toContain("This chat only");

      const rec = store.getDecryptedItem("login-shop");
      if (rec === null) throw new Error("Expected login-shop");
      store.approveRequest({
        requestId: req.id,
        itemId: rec.summary.id,
        fields: slotsForApprovedItems(rec.payload),
        grantScope: "chat",
      });

      const matchSameChat = store.findActiveLoginGrant(
        "shop.example.com",
        "topic-chat-a",
      );
      expect(matchSameChat?.scope).toBe("chat");
      expect(matchSameChat?.chatSessionId).toBe("topic-chat-a");

      const matchOtherChat = store.findActiveLoginGrant(
        "shop.example.com",
        "topic-chat-b",
      );
      expect(matchOtherChat).toBeNull();
    } finally {
      store.close();
    }
  });
});

type FakeListener = (event: unknown) => void;

class FakeEl {
  readonly tagName: string;
  id = "";
  className = "";
  textContent = "";
  value = "";
  label = "";
  title = "";
  disabled = false;
  selected = false;
  hidden = false;
  selectedIndex = -1;
  parentElement: FakeEl | null = null;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeEl[] = [];
  readonly listeners = new Map<string, FakeListener[]>();
  readonly classList = {
    add: (cls: string) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      set.add(cls);
      this.className = [...set].join(" ");
    },
    remove: (cls: string) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      set.delete(cls);
      this.className = [...set].join(" ");
    },
    contains: (cls: string) =>
      this.className.split(/\s+/u).filter(Boolean).includes(cls),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get options(): FakeEl[] {
    return this.querySelectorAll("option");
  }

  append(...nodes: readonly FakeEl[]): void {
    for (const child of nodes) {
      child.parentElement = this;
      this.children.push(child);
    }
  }

  appendChild(child: FakeEl): FakeEl {
    this.append(child);
    return child;
  }

  remove(): void {
    if (this.parentElement === null) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx !== -1) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  replaceWith(replacement: FakeEl): void {
    if (this.parentElement === null) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx !== -1) {
      replacement.parentElement = this.parentElement;
      this.parentElement.children.splice(idx, 1, replacement);
    }
    this.parentElement = null;
  }

  closest(selector: string): FakeEl | null {
    return findClosestEl(this, selector);
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
    if (name === "hidden") this.hidden = true;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "hidden") this.hidden = false;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  addEventListener(type: string, fn: FakeListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }

  querySelectorAll(selector: string): FakeEl[] {
    const selectors = selector
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const out: FakeEl[] = [];
    const visit = (node: FakeEl): void => {
      for (const child of node.children) {
        if (selectors.some((sel) => matchesSimpleSelector(child, sel))) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

function findClosestEl(start: FakeEl, selector: string): FakeEl | null {
  let cur: FakeEl | null = start;
  while (cur !== null) {
    if (matchesSimpleSelector(cur, selector)) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function matchesSimpleSelector(el: FakeEl, sel: string): boolean {
  if (sel.startsWith("#")) return el.id === sel.slice(1);
  if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));
  if (/^[a-z0-9]+$/iu.test(sel)) return el.tagName === sel.toUpperCase();
  if (sel === 'time[data-local-time="true"]') {
    return (
      el.tagName === "TIME" &&
      (el.dataset["localTime"] === "true" ||
        el.attrs.get("data-local-time") === "true")
    );
  }
  if (sel === "[data-expires-at]") return el.dataset["expiresAt"] !== undefined;
  if (sel === "[data-policy-badge]") {
    return el.dataset["policyBadge"] !== undefined;
  }
  const hrefMatch = /^a\[href="([^"]+)"\]$/u.exec(sel);
  if (hrefMatch !== null) {
    return el.tagName === "A" && el.attrs.get("href") === hrefMatch[1];
  }
  const actionMatch = /^\[data-action="([^"]+)"\]$/u.exec(sel);
  if (actionMatch !== null) return el.dataset["action"] === actionMatch[1];
  return false;
}

function createFakeDoc(): {
  readonly root: FakeEl;
  readonly doc: {
    readonly documentElement: FakeEl;
    readonly createElement: (tag: string) => FakeEl;
    readonly querySelector: (sel: string) => FakeEl | null;
    readonly querySelectorAll: (sel: string) => FakeEl[];
  };
} {
  const root = new FakeEl("html");
  const doc = {
    documentElement: root,
    createElement: (tag: string) => new FakeEl(tag),
    querySelector: (sel: string) => root.querySelectorAll(sel)[0] ?? null,
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
  };
  return { root, doc };
}

async function withFakeGlobalsAsync<T>(
  overrides: Readonly<Record<string, unknown>>,
  run: () => Promise<T>,
): Promise<T> {
  const prev = new Map<
    string,
    { readonly had: boolean; readonly val: unknown }
  >();
  for (const [key, value] of Object.entries(overrides)) {
    prev.set(key, {
      had: Reflect.has(globalThis, key),
      val: Reflect.get(globalThis, key),
    });
    Reflect.set(globalThis, key, value);
  }
  try {
    return await run();
  } finally {
    for (const [key, entry] of prev.entries()) {
      if (entry.had) Reflect.set(globalThis, key, entry.val);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

describe("iris-vault client DOM behaviors", () => {
  it("resets #approve-grant-scope to once on cross-domain override and handles 0-match filter", async () => {
    const { root, doc } = createFakeDoc();
    const search = new FakeEl("input");
    search.id = "approve-item-search";
    const select = new FakeEl("select");
    select.id = "approve-item-id";
    select.dataset["targetDomain"] = "shop.example.com";

    const matchedOpt = new FakeEl("option");
    matchedOpt.value = "login-shop";
    matchedOpt.textContent = "Shop Login";
    matchedOpt.dataset["crossDomain"] = "0";
    matchedOpt.dataset["domains"] = "shop.example.com";
    matchedOpt.dataset["search"] = "shop login shop.example.com";

    const crossOpt = new FakeEl("option");
    crossOpt.value = "login-acme";
    crossOpt.textContent = "Acme Portal";
    crossOpt.dataset["crossDomain"] = "1";
    crossOpt.dataset["domains"] = "acme.example.com";
    crossOpt.dataset["search"] = "acme portal acme.example.com";

    select.append(matchedOpt, crossOpt);
    select.selectedIndex = 0;
    select.value = "login-shop";

    const emptyNote = new FakeEl("p");
    emptyNote.id = "approve-item-empty";
    emptyNote.hidden = true;

    const scopeSelect = new FakeEl("select");
    scopeSelect.id = "approve-grant-scope";
    scopeSelect.value = "chat";

    const crossNote = new FakeEl("p");
    crossNote.id = "approve-cross-domain-note";
    crossNote.hidden = true;

    const warnEl = new FakeEl("div");
    warnEl.id = "approve-override-warn";

    root.append(search, select, emptyNote, scopeSelect, crossNote, warnEl);

    await withFakeGlobalsAsync({ document: doc }, async () => {
      bindApproveItemPicker();
      expect(scopeSelect.value).toBe("chat");
      expect(crossNote.hidden).toBe(true);

      // Select cross-domain item -> scope resets to "once" and note reveals
      select.selectedIndex = 1;
      select.value = "login-acme";
      select.dispatch("change");
      expect(scopeSelect.value).toBe("once");
      expect(crossNote.hidden).toBe(false);
      expect(crossNote.textContent).toBe(
        "Cross-domain override — grant scope reset to one-time use.",
      );
      expect(warnEl.textContent).toContain("acme.example.com");

      // Switch back to matching-domain item -> note hides again
      select.selectedIndex = 0;
      select.value = "login-shop";
      syncOverrideWarning(select);
      expect(crossNote.hidden).toBe(true);
      expect(crossNote.textContent).toBe("");

      // Search with 0 matches -> shows empty note and disables select with placeholder
      search.value = "nonexistent-xyz";
      search.dispatch("input");
      expect(emptyNote.hidden).toBe(false);
      expect(emptyNote.textContent).toBe("No vault items match that filter.");
      expect(select.disabled).toBe(true);
      expect(select.options).toHaveLength(1);
      expect(select.options[0]?.textContent).toBe("No matching items");
      expect(select.options[0]?.disabled).toBe(true);

      // Restore query -> select re-enables and empty note hides
      search.value = "acme";
      search.dispatch("input");
      expect(emptyNote.hidden).toBe(true);
      expect(select.disabled).toBe(false);
      expect(select.value).toBe("login-acme");
      expect(scopeSelect.value).toBe("once");
      expect(crossNote.hidden).toBe(false);
    });
  });

  it("formats local times, toggles persisted theme, confirms destructive buttons, and expires countdown", async () => {
    vi.useFakeTimers();
    try {
      const { root, doc } = createFakeDoc();
      const timeEl = new FakeEl("time");
      timeEl.dataset["localTime"] = "true";
      timeEl.setAttribute("datetime", "2026-12-26T15:30:00.000Z");
      timeEl.textContent = "Dec 26, 2026";

      const themeBtn = new FakeEl("button");
      themeBtn.id = "vault-theme-toggle";

      const banner = new FakeEl("div");
      banner.id = "vault-status-banner";
      banner.hidden = true;

      const revokeBtn = new FakeEl("button");
      revokeBtn.textContent = "Revoke";

      const card = new FakeEl("section");
      card.id = "approve-card";
      card.dataset["expiresAt"] = new Date(Date.now() + 2000).toISOString();
      const ttl = new FakeEl("span");
      ttl.id = "ttl-countdown";
      const approveBtn = new FakeEl("button");
      approveBtn.id = "approve-btn";
      const denyBtn = new FakeEl("button");
      denyBtn.id = "deny-btn";
      const picker = new FakeEl("select");
      picker.id = "approve-item-id";
      card.append(ttl, approveBtn, denyBtn, picker);
      root.append(timeEl, themeBtn, banner, revokeBtn, card);

      const store = new Map<string, string>();
      const fakeStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      };

      await withFakeGlobalsAsync(
        {
          document: doc,
          localStorage: fakeStorage,
          matchMedia: () => ({ matches: false }),
        },
        async () => {
          formatLocalTimes();
          expect(timeEl.title).toBe("2026-12-26T15:30:00.000Z");
          expect(timeEl.textContent).toContain("2026");

          initThemeToggle();
          themeBtn.dispatch("click");
          expect(root.dataset["theme"]).toBe("dark");
          expect(store.get("iris.vault.theme")).toBe("dark");

          // Second click reverts to system light
          themeBtn.dispatch("click");
          expect(root.dataset["theme"]).toBeUndefined();
          expect(store.has("iris.vault.theme")).toBe(false);

          // Banner shows then auto-clears after 4.5s
          showStatus("Login grant revoked.");
          expect(banner.hidden).toBe(false);
          expect(banner.textContent).toBe("Login grant revoked.");
          vi.advanceTimersByTime(4500);
          expect(banner.hidden).toBe(true);
          expect(banner.textContent).toBe("");

          // 2-step armOrConfirm arms then auto-reverts, then confirms on 2nd click
          expect(armOrConfirm(revokeBtn, "Confirm?")).toBe(false);
          expect(revokeBtn.textContent).toBe("Confirm?");
          expect(revokeBtn.classList.contains("btn-confirming")).toBe(true);
          vi.advanceTimersByTime(5000);
          expect(revokeBtn.textContent).toBe("Revoke");
          expect(revokeBtn.classList.contains("btn-confirming")).toBe(false);

          expect(armOrConfirm(revokeBtn, "Confirm?")).toBe(false);
          expect(armOrConfirm(revokeBtn, "Confirm?")).toBe(true);
          expect(revokeBtn.disabled).toBe(true);
          expect(revokeBtn.textContent).toBe("Removing…");

          // Countdown expires, stops interval, and disables Approve, Deny, and picker
          card.dataset["expiresAt"] = new Date(Date.now() + 2000).toISOString();
          startCountdown();
          expect(ttl.textContent).toBe("Expires in 0:02");
          expect(approveBtn.disabled).toBe(false);
          expect(denyBtn.disabled).toBe(false);
          vi.advanceTimersByTime(2500);
          expect(ttl.textContent).toBe(
            "Expired — start a new request from Iris",
          );
          expect(approveBtn.disabled).toBe(true);
          expect(denyBtn.disabled).toBe(true);
          expect(picker.disabled).toBe(true);

          // Popup close fallback when browser blocks window.close()
          const returnRow = new FakeEl("div");
          returnRow.id = "approve-return-row";
          returnRow.style["display"] = "none";
          returnRow.hidden = true;
          card.append(returnRow);
          tryCloseOrReturn();
          expect(returnRow.hidden).toBe(false);
          expect(returnRow.style["display"]).toBe("flex");
          expect(banner.textContent).toBe("You can close this tab.");
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("iris-vault in-place dashboard updates", () => {
  it("updates grant removal and item policy toggle in place without reloading", async () => {
    const { root, doc } = createFakeDoc();
    const banner = new FakeEl("div");
    banner.id = "vault-status-banner";
    banner.hidden = true;
    const jumpLink = new FakeEl("a");
    jumpLink.setAttribute("href", "#grants");
    jumpLink.textContent = "Remembered Logins (1)";
    const metricBox = new FakeEl("div");
    metricBox.className = "metric-box";
    const metricLabel = new FakeEl("div");
    metricLabel.className = "metric-label";
    metricLabel.textContent = "Active Login Grants";
    const metricVal = new FakeEl("div");
    metricVal.className = "metric-val";
    metricVal.textContent = "1";
    metricBox.append(metricLabel, metricVal);

    const grantsSec = new FakeEl("section");
    grantsSec.id = "grants";
    const tableWrap = new FakeEl("div");
    tableWrap.className = "table-wrap";
    const table = new FakeEl("table");
    const tbody = new FakeEl("tbody");
    const tr = new FakeEl("tr");
    const td = new FakeEl("td");
    const revokeBtn = new FakeEl("button");
    revokeBtn.textContent = "Revoke";
    revokeBtn.dataset["action"] = "revoke-grant";
    revokeBtn.dataset["id"] = "grant-1";
    td.append(revokeBtn);
    tr.append(td);
    tbody.append(tr);
    table.append(tbody);
    tableWrap.append(table);
    grantsSec.append(tableWrap);

    const itemTr = new FakeEl("tr");
    const policyBtn = new FakeEl("button");
    policyBtn.textContent = "Ask (Deny)";
    policyBtn.dataset["action"] = "toggle-policy";
    policyBtn.dataset["id"] = "item-1";
    policyBtn.dataset["next"] = "deny";
    itemTr.append(policyBtn);

    root.append(banner, jumpLink, metricBox, grantsSec, itemTr);

    const reloadSpy = vi.fn();
    const fetchSpy = vi.fn(async () => Response.json({ ok: true }));

    await withFakeGlobalsAsync(
      {
        document: doc,
        fetch: fetchSpy,
        location: { reload: reloadSpy, assign: reloadSpy },
      },
      async () => {
        // 1st click arms revoke without calling fetch
        await handleActionClick(revokeBtn);
        expect(fetchSpy).toHaveBeenCalledTimes(0);
        expect(revokeBtn.textContent).toBe("Confirm?");
        expect(revokeBtn.classList.contains("btn-confirming")).toBe(true);

        // 2nd click deletes row, updates counts, replaces empty table, shows banner
        await handleActionClick(revokeBtn);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(reloadSpy).toHaveBeenCalledTimes(0);
        expect(tbody.children).toHaveLength(0);
        expect(jumpLink.textContent).toBe("Remembered Logins (0)");
        expect(metricVal.textContent).toBe("0");
        expect(grantsSec.children[0]?.textContent).toBe(
          "No active login grants.",
        );
        expect(banner.textContent).toBe("Revoked login grant.");

        // Toggle policy updates button state in place without reload
        await handleActionClick(policyBtn);
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(reloadSpy).toHaveBeenCalledTimes(0);
        expect(policyBtn.dataset["next"]).toBe("ask");
        expect(policyBtn.textContent).toBe("Denied (Unblock)");
        expect(policyBtn.classList.contains("btn-danger")).toBe(true);
        expect(banner.textContent).toBe("Item blocked from Iris Vault.");
      },
    );
  });
});

describe("links from Iris for iPhone", () => {
  it("sends Safari to the same request in Iris, and nowhere else", async () => {
    const store = await VaultStore.open(":memory:", randomBytes(32));
    const app = createVaultWebApp({
      store,
      webauthn: {
        rpID: "iris.example.com",
        rpName: "Iris Vault",
        expectedOrigin: "https://iris.example.com:8445",
        operatorLogin: "operator@example.com",
      },
      irisUrl: "https://iris.example.com",
      requireTailscaleHeader: false,
    });
    const found = await app.request("/task/task-123");
    expect(found.status).toBe(302);
    expect(found.headers.get("Location")).toBe(
      "https://iris.example.com/?irisApproval=1&irisApprovalId=task-123",
    );
    const other = await app.request(
      `/task/${encodeURIComponent("//evil.example.com")}`,
    );
    expect(other.status).toBe(404);
    store.close();
  });
});
