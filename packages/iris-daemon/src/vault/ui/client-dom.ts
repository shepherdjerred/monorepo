import * as wa from "./client-webauthn.ts";

const THEME_KEY = "iris.vault.theme";
const TIME_FMT: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
};
const CROSS_NOTE = "Cross-domain override — grant scope reset to one-time use.";
const set = Reflect.set;
const get = Reflect.get;
let lastCopyMsg = "";
const copyTimers = new WeakMap<object, ReturnType<typeof setTimeout>>();

export const asObj = (v: unknown): object | null =>
  v !== null && typeof v === "object" ? v : null;
export const boolProp = (o: object | null, k: string): boolean =>
  o !== null && Boolean(get(o, k));
export const readDataset = (el: object, k: string): string =>
  wa.strField(wa.asRecord(get(el, "dataset")), k);
export function strProp(o: object | null, k: string): string {
  const v: unknown = o === null ? "" : get(o, k);
  return typeof v === "string" ? v : "";
}
export function call(o: object | null, m: string, a: unknown[] = []): unknown {
  const fn: unknown = o === null ? undefined : get(o, m);
  return typeof fn === "function" ? Reflect.apply(fn, o, a) : undefined;
}
export function on(
  o: object | null,
  ev: string,
  fn: (e: unknown) => void,
  cap = false,
): void {
  call(o, "addEventListener", cap ? [ev, fn, true] : [ev, fn]);
}
export function setAttr(el: object, k: string, v: string | null): void {
  if (v === null) call(el, "removeAttribute", [k]);
  else call(el, "setAttribute", [k, v]);
}
export const setText = (el: object | null, text: string): void => {
  if (el !== null) set(el, "textContent", text);
};
export function queryAll(sel: string, root?: object | null): object[] {
  const host = root === undefined ? wa.getDomDoc() : root;
  const list = asObj(call(host, "querySelectorAll", [sel]));
  const out: object[] = [];
  if (list === null) return out;
  for (let i = 0; i < Number(get(list, "length") ?? 0); i += 1) {
    const item = asObj(get(list, i));
    if (item !== null) out.push(item);
  }
  return out;
}
export function setHidden(el: object, hidden: boolean): void {
  set(el, "hidden", hidden);
  setAttr(el, "hidden", hidden ? "" : null);
}
export function toggleClass(el: object, cls: string, enable: boolean): void {
  const list = asObj(get(el, "classList"));
  if (list !== null) {
    call(list, enable ? "add" : "remove", [cls]);
    return;
  }
  const cur = strProp(el, "className").split(/\s+/u);
  const parts = cur.filter((t) => t !== "" && t !== cls);
  if (enable) parts.push(cls);
  set(el, "className", parts.join(" "));
}
export function revealReturnRow(): void {
  const row = wa.queryEl("#approve-return-row");
  if (row === null) return;
  const st = asObj(get(row, "style"));
  if (st !== null) set(st, "display", "flex");
  setHidden(row, false);
}
export function tryCloseOrReturn(): void {
  try {
    call(globalThis, "close");
  } catch {
    /* Browser blocked close. */
  }
  revealReturnRow();
  if (boolProp(globalThis, "closed")) return;
  const card = wa.queryEl("#approve-card");
  const irisUrl = card === null ? "" : readDataset(card, "irisUrl");
  if (irisUrl !== "") {
    wa.reloadPage(irisUrl);
    return;
  }
  const el = wa.queryEl("#vault-status-banner") ?? wa.queryEl("#vault-status");
  if (el === null) return;
  set(el, "textContent", "You can close this tab.");
  setHidden(el, false);
  toggleClass(el, "visible", true);
}

function clearCopy(btn: object, tip: object | null): void {
  setAttr(btn, "data-copied", null);
  setAttr(btn, "data-failed", null);
  setText(tip, "");
}
function reportCopy(btn: object, ok: boolean): void {
  const tip = asObj(get(btn, "nextElementSibling"));
  const prev = copyTimers.get(btn);
  if (prev !== undefined) clearTimeout(prev);
  clearCopy(btn, tip);
  let msg = ok ? "Copied" : "Copy failed";
  if (msg === lastCopyMsg) msg += "\u{00A0}";
  lastCopyMsg = msg;
  setAttr(btn, ok ? "data-copied" : "data-failed", "");
  setText(tip, msg);
  copyTimers.set(
    btn,
    setTimeout(() => {
      clearCopy(btn, tip);
    }, 2000),
  );
}
async function copyText(btn: object, target: object): Promise<void> {
  const text = strProp(target, "textContent").trim();
  if (text === "") return;
  const nav = asObj(get(globalThis, "navigator"));
  const clip = wa.asRecord(nav === null ? null : get(nav, "clipboard"));
  const write: unknown = clip["writeText"];
  if (typeof write !== "function") {
    reportCopy(btn, false);
    return;
  }
  try {
    await Promise.resolve(Reflect.apply(write, clip, [text]));
    reportCopy(btn, true);
  } catch {
    reportCopy(btn, false);
  }
}
export function bindCopyHandlers(doc: object): void {
  if ("CommandEvent" in globalThis) {
    const onCmd = (ev: unknown) => {
      const o = asObj(ev);
      if (o === null || strProp(o, "command") !== "--copy") return;
      const src = asObj(get(o, "source"));
      const tgt = asObj(get(o, "target"));
      if (src !== null && tgt !== null) void copyText(src, tgt);
    };
    on(doc, "command", onCmd, true);
    return;
  }
  on(doc, "click", (ev) => {
    const o = asObj(ev);
    if (o === null || boolProp(o, "defaultPrevented")) return;
    const t = asObj(get(o, "target"));
    const btn = asObj(call(t, "closest", ['button[command="--copy"]']));
    const id = call(btn, "getAttribute", ["commandfor"]);
    const tgt =
      typeof id === "string" && id !== "" ? wa.queryEl(`#${id}`) : null;
    if (btn !== null && tgt !== null) void copyText(btn, tgt);
  });
}
export function bindItemSearch(): void {
  const input = wa.queryEl("#vault-item-search");
  const table = wa.queryEl("#vault-items-table");
  if (input === null || table === null) return;
  const countEl = wa.queryEl("#vault-items-count");
  on(input, "input", () => {
    const q = strProp(input, "value").trim().toLowerCase();
    let n = 0;
    for (const row of queryAll("tbody tr", table)) {
      const text = strProp(row, "textContent").toLowerCase();
      const ok = q === "" || text.includes(q);
      const st = asObj(get(row, "style"));
      if (st !== null) set(st, "display", ok ? "" : "none");
      if (ok) n += 1;
    }
    setText(countEl, String(n));
  });
}
export function formatLocalTimes(root?: object | null): void {
  for (const el of queryAll('time[data-local-time="true"]', root)) {
    const a = call(el, "getAttribute", ["datetime"]);
    const raw = typeof a === "string" && a !== "" ? a : strProp(el, "dateTime");
    const d = raw === "" ? null : new Date(raw);
    if (d === null || Number.isNaN(d.getTime())) continue;
    setAttr(el, "title", raw);
    set(el, "title", raw);
    set(el, "textContent", d.toLocaleString([], TIME_FMT));
  }
}

type Theme = "light" | "dark";
const asTheme = (v: unknown): Theme | null =>
  v === "light" || v === "dark" ? v : null;
function storeTheme(next?: Theme | null): Theme | null {
  try {
    const ls = asObj(get(globalThis, "localStorage"));
    if (next === undefined) return asTheme(call(ls, "getItem", [THEME_KEY]));
    if (next === null) call(ls, "removeItem", [THEME_KEY]);
    else call(ls, "setItem", [THEME_KEY, next]);
  } catch {
    /* Ignore blocked storage. */
  }
  return next ?? null;
}
function sysTheme(): Theme | null {
  const q = "(prefers-color-scheme: dark)";
  const mq = asObj(call(globalThis, "matchMedia", [q]));
  return mq === null ? null : boolProp(mq, "matches") ? "dark" : "light";
}
function applyTheme(theme: Theme | null): void {
  const root = asObj(get(wa.getDomDoc() ?? {}, "documentElement"));
  if (root !== null) {
    const ds = asObj(get(root, "dataset"));
    if (ds !== null) {
      if (theme === null) Reflect.deleteProperty(ds, "theme");
      else set(ds, "theme", theme);
    }
    setAttr(root, "data-theme", theme);
  }
  const meta = wa.queryEl('meta[name="color-scheme"]');
  if (meta !== null) set(meta, "content", theme ?? "light dark");
  const btn = wa.queryEl("#vault-theme-toggle");
  if (btn === null) return;
  const eff = theme ?? sysTheme() ?? "light";
  setAttr(btn, "aria-pressed", String(eff === "dark"));
  if (Number(get(btn, "childElementCount") ?? 0) === 0) {
    set(btn, "textContent", eff === "dark" ? "Light" : "Dark");
  }
}
export function initThemeToggle(): void {
  applyTheme(storeTheme());
  on(globalThis, "storage", (ev) => {
    if (strProp(asObj(ev), "key") === THEME_KEY) applyTheme(storeTheme());
  });
  on(wa.queryEl("#vault-theme-toggle"), "click", () => {
    const root = asObj(get(wa.getDomDoc() ?? {}, "documentElement"));
    const sys = sysTheme();
    const rootVal = root === null ? null : asTheme(readDataset(root, "theme"));
    const cur = storeTheme() ?? rootVal ?? sys ?? "light";
    const next: Theme = cur === "dark" ? "light" : "dark";
    const val: Theme | null = sys !== null && next === sys ? null : next;
    storeTheme(val);
    applyTheme(val);
  });
}

type Opt = {
  readonly group: string;
  readonly el: object;
  readonly value: string;
  readonly search: string;
};
function snapOpt(el: object): Opt {
  const p = asObj(get(el, "parentElement"));
  const isGrp = strProp(p, "tagName").toUpperCase() === "OPTGROUP";
  const fb = `${strProp(el, "textContent")} ${readDataset(el, "domains")}`;
  const search = readDataset(el, "search") || fb.trim().toLowerCase();
  return {
    group: isGrp ? strProp(p, "label") : "",
    el,
    value: strProp(el, "value"),
    search,
  };
}
function renderEmptySelect(select: object): void {
  const ph = asObj(call(wa.getDomDoc(), "createElement", ["option"]));
  if (ph !== null) {
    Object.assign(ph, {
      value: "",
      textContent: "No matching items",
      disabled: true,
      selected: true,
    });
    call(select, "appendChild", [ph]);
  }
  set(select, "value", "");
  set(select, "disabled", true);
  const emptyEl = wa.queryEl("#approve-item-empty");
  if (emptyEl === null) return;
  set(emptyEl, "textContent", "No vault items match that filter.");
  setHidden(emptyEl, false);
}
function addOpt(select: object, groups: Map<string, object>, m: Opt): void {
  if (m.group === "") {
    call(select, "appendChild", [m.el]);
    return;
  }
  let grp = groups.get(m.group);
  if (grp === undefined) {
    grp =
      asObj(call(wa.getDomDoc(), "createElement", ["optgroup"])) ?? undefined;
    if (grp === undefined) return;
    set(grp, "label", m.group);
    call(select, "appendChild", [grp]);
    groups.set(m.group, grp);
  }
  call(grp, "appendChild", [m.el]);
}
function rebuildSelect(
  select: object,
  matches: readonly Opt[],
  prev: string,
): void {
  const nodes = queryAll("optgroup, option", select);
  if (nodes.length > 0 && typeof get(nodes[0] ?? {}, "remove") === "function") {
    for (const n of nodes) call(n, "remove");
  } else set(select, "textContent", "");
  const real = matches.filter((m) => m.value !== "");
  if (real.length === 0) {
    renderEmptySelect(select);
    return;
  }
  set(select, "disabled", false);
  const emptyEl = wa.queryEl("#approve-item-empty");
  if (emptyEl !== null) setHidden(emptyEl, true);
  const groups = new Map<string, object>();
  for (const m of matches) addOpt(select, groups, m);
  if (prev !== "" && matches.some((m) => m.value === prev))
    set(select, "value", prev);
  else if (matches[0]?.value !== "") set(select, "value", real[0]?.value ?? "");
}
function findSelectedOpt(select: object): object | null {
  const idx = Number(get(select, "selectedIndex") ?? -1);
  const opts = asObj(get(select, "options"));
  const indexed = opts !== null && idx >= 0 ? asObj(get(opts, idx)) : null;
  if (indexed !== null) return indexed;
  const val = strProp(select, "value");
  if (val === "") return null;
  return (
    queryAll("option", select).find((o) => strProp(o, "value") === val) ?? null
  );
}
function isCrossDomainOpt(select: object, opt: object | null): boolean {
  if (opt === null || strProp(opt, "value") === "") return false;
  const flag = readDataset(opt, "crossDomain");
  if (flag === "1" || flag === "0") return flag === "1";
  const t = readDataset(select, "targetDomain").trim().toLowerCase();
  if (t === "") return false;
  const raw = readDataset(opt, "domains").split(",");
  const list = raw.map((d) => d.trim().toLowerCase()).filter(Boolean);
  return !list.some(
    (d) => d === t || d.endsWith(`.${t}`) || t.endsWith(`.${d}`),
  );
}
export function syncOverrideWarning(select: object): void {
  const warnEl = wa.queryEl("#approve-override-warn");
  const noteEl = wa.queryEl("#approve-cross-domain-note");
  const selOpt = findSelectedOpt(select);
  if (!isCrossDomainOpt(select, selOpt)) {
    if (warnEl !== null) set(warnEl, "className", "status warn");
    setText(warnEl, "");
    setText(noteEl, "");
    if (noteEl !== null) setHidden(noteEl, true);
    return;
  }
  const scopeEl = wa.queryEl("#approve-grant-scope");
  if (scopeEl !== null) set(scopeEl, "value", "once");
  setText(noteEl, CROSS_NOTE);
  if (noteEl !== null) setHidden(noteEl, false);
  if (warnEl === null || selOpt === null) return;
  const target = readDataset(select, "targetDomain");
  const saved = readDataset(selOpt, "domains") || "no saved website URL";
  set(warnEl, "className", "status visible warn");
  const msg = `Cross-domain override: this login is saved for ${saved} (not ${target}). Approving with your passkey fills it on ${target}.`;
  set(warnEl, "textContent", msg);
}
export function bindApproveItemPicker(): void {
  const select = wa.queryEl("#approve-item-id");
  if (select === null || wa.getDomDoc() === null) return;
  const all = queryAll("option", select).map((opt) => snapOpt(opt));
  on(select, "change", () => {
    syncOverrideWarning(select);
  });
  syncOverrideWarning(select);
  const search = wa.queryEl("#approve-item-search");
  if (search === null) return;
  const countEl = wa.queryEl("#approve-item-count");
  on(search, "input", () => {
    const q = strProp(search, "value").trim().toLowerCase();
    const hit =
      q === ""
        ? all
        : all.filter((o) => o.value !== "" && o.search.includes(q));
    const n = hit.filter((o) => o.value !== "").length;
    const lbl =
      n === 0 ? "0 matches" : `${String(n)} match${n === 1 ? "" : "es"}`;
    setText(countEl, lbl);
    rebuildSelect(select, hit, strProp(select, "value"));
    syncOverrideWarning(select);
  });
}
