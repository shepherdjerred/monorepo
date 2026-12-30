export const VAULT_CSS = `
:root {
  color-scheme: light dark;
  interpolate-size: allow-keywords;
  --bg: #faf9f5;
  --surface: #ffffff;
  --subtle: #efece4;
  --sidebar: #f4f2ec;
  --code: #f2efe7;
  --hover: rgb(31 30 28 / 0.045);
  --fg: #1f1e1c;
  --fg-secondary: #55524b;
  --muted: #69655d;
  --accent: #a64b2a;
  --accent-fg: #ffffff;
  --accent-soft: rgb(166 75 42 / 0.1);
  --danger: #b91c1c;
  --danger-fg: #ffffff;
  --danger-soft: rgb(185 28 28 / 0.08);
  --ok: #15803d;
  --ok-soft: rgb(21 128 61 / 0.09);
  --warn: #a16207;
  --warn-soft: rgb(161 98 7 / 0.1);
  --border: rgb(31 30 28 / 0.1);
  --border-strong: rgb(31 30 28 / 0.16);
  --shadow-card: 0 1px 2px rgb(31 30 28 / 0.04);
  --shadow-popover: 0 12px 32px rgb(31 30 28 / 0.13), 0 1px 3px rgb(31 30 28 / 0.06);
  --scrollbar-thumb: #807b72;
  --scrollbar-track: #efece4;
  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 16px;
  --target-size: 32px;
  --font-serif: "Newsreader", "Iowan Old Style", Georgia, serif;
  --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  accent-color: var(--accent);
  scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
}
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme="light"])) {
    --bg: #191816;
    --surface: #22201d;
    --subtle: #2a2824;
    --sidebar: #141311;
    --code: #1d1b18;
    --hover: rgb(243 241 236 / 0.06);
    --fg: #f3f1ec;
    --fg-secondary: #bbb7ae;
    --muted: #a39e93;
    --accent: #e08a66;
    --accent-fg: #191816;
    --accent-soft: rgb(224 138 102 / 0.16);
    --danger: #f87171;
    --danger-fg: #191816;
    --danger-soft: rgb(248 113 113 / 0.12);
    --ok: #4ade80;
    --ok-soft: rgb(74 222 128 / 0.12);
    --warn: #fbbf24;
    --warn-soft: rgb(251 191 36 / 0.12);
    --border: rgb(243 241 236 / 0.1);
    --border-strong: rgb(243 241 236 / 0.18);
    --shadow-card: 0 1px 3px rgb(0 0 0 / 0.24);
    --shadow-popover: 0 14px 36px rgb(0 0 0 / 0.5), 0 1px 3px rgb(0 0 0 / 0.3);
    --scrollbar-thumb: #7d776d;
    --scrollbar-track: #22201d;
  }
}
@supports (color: light-dark(white, black)) {
  :root {
    --bg: light-dark(#faf9f5, #191816);
    --surface: light-dark(#ffffff, #22201d);
    --subtle: light-dark(#efece4, #2a2824);
    --sidebar: light-dark(#f4f2ec, #141311);
    --code: light-dark(#f2efe7, #1d1b18);
    --hover: light-dark(rgb(31 30 28 / 0.045), rgb(243 241 236 / 0.06));
    --fg: light-dark(#1f1e1c, #f3f1ec);
    --fg-secondary: light-dark(#55524b, #bbb7ae);
    --muted: light-dark(#69655d, #a39e93);
    --accent: light-dark(#a64b2a, #e08a66);
    --accent-fg: light-dark(#ffffff, #191816);
    --accent-soft: light-dark(rgb(166 75 42 / 0.1), rgb(224 138 102 / 0.16));
    --danger: light-dark(#b91c1c, #f87171);
    --danger-fg: light-dark(#ffffff, #191816);
    --danger-soft: light-dark(rgb(185 28 28 / 0.08), rgb(248 113 113 / 0.12));
    --ok: light-dark(#15803d, #4ade80);
    --ok-soft: light-dark(rgb(21 128 61 / 0.09), rgb(74 222 128 / 0.12));
    --warn: light-dark(#a16207, #fbbf24);
    --warn-soft: light-dark(rgb(161 98 7 / 0.1), rgb(251 191 36 / 0.12));
    --border: light-dark(rgb(31 30 28 / 0.1), rgb(243 241 236 / 0.1));
    --border-strong: light-dark(rgb(31 30 28 / 0.16), rgb(243 241 236 / 0.18));
    --scrollbar-thumb: light-dark(#807b72, #7d776d);
    --scrollbar-track: light-dark(#efece4, #22201d);
  }
}
html[data-theme="light"],
:root:has(> head > meta[name="color-scheme"][content="light"]) {
  color-scheme: light;
  --shadow-card: 0 1px 2px rgb(31 30 28 / 0.04);
  --shadow-popover: 0 12px 32px rgb(31 30 28 / 0.13), 0 1px 3px rgb(31 30 28 / 0.06);
}
html[data-theme="dark"],
:root:has(> head > meta[name="color-scheme"][content="dark"]) {
  color-scheme: dark;
  --bg: #191816; --surface: #22201d; --subtle: #2a2824; --sidebar: #141311; --code: #1d1b18;
  --hover: rgb(243 241 236 / 0.06); --fg: #f3f1ec; --fg-secondary: #bbb7ae; --muted: #a39e93;
  --accent: #e08a66; --accent-fg: #191816; --accent-soft: rgb(224 138 102 / 0.16);
  --danger: #f87171; --danger-fg: #191816; --danger-soft: rgb(248 113 113 / 0.12);
  --ok: #4ade80; --ok-soft: rgb(74 222 128 / 0.12);
  --warn: #fbbf24; --warn-soft: rgb(251 191 36 / 0.12);
  --border: rgb(243 241 236 / 0.1); --border-strong: rgb(243 241 236 / 0.18);
  --shadow-card: 0 1px 3px rgb(0 0 0 / 0.24);
  --shadow-popover: 0 14px 36px rgb(0 0 0 / 0.5), 0 1px 3px rgb(0 0 0 / 0.3);
  --scrollbar-thumb: #7d776d; --scrollbar-track: #22201d;
}
@media (pointer: coarse) { :root { --target-size: 44px; } }
@media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto; } }
*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0; font-family: var(--font-sans); font-size: 15px; line-height: 1.55;
  background: var(--bg); color: var(--fg); overflow-wrap: break-word; -webkit-font-smoothing: antialiased;
}
::selection { background: color-mix(in srgb, var(--accent) 24%, var(--bg)); color: var(--fg); }
h1, h2, h3 { font-family: var(--font-serif); font-weight: 500; letter-spacing: -0.015em; text-wrap: balance; }
p, li, .muted { text-wrap: pretty; }
code, pre, .mono { font-family: var(--font-mono); }
code { font-size: 0.86em; padding: 1px 5px; border-radius: 5px; background: var(--code); }
:where(a:any-link, button, input, select, textarea, .table-wrap):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.visually-hidden:where(:not(:focus-within, :active)) {
  position: absolute !important; clip-path: inset(50%) !important; overflow: hidden !important;
  width: 1px !important; height: 1px !important; margin: -1px !important; padding: 0 !important;
  border: 0 !important; white-space: nowrap !important;
}
.topbar {
  position: sticky; top: 0; z-index: 20; display: flex; align-items: center;
  justify-content: space-between; gap: 12px; padding: 10px 20px;
  background: var(--sidebar); border-bottom: 1px solid var(--border); flex-wrap: wrap;
}
.topbar-actions, .nav { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.topbar-actions { gap: 8px; }
.brand-crumb { display: inline-flex; align-items: center; gap: 8px; }
.brand-link {
  display: inline-flex; align-items: center; gap: 7px; font-family: var(--font-serif);
  font-weight: 500; font-size: 1.2rem; letter-spacing: -0.02em; color: var(--fg); text-decoration: none;
}
.brand-link:hover { color: var(--accent); }
.iris-brand-mark { color: var(--accent); flex: 0 0 auto; }
.crumb-sep { color: var(--muted); font-weight: 400; }
.brand-section { font-family: var(--font-serif); font-size: 1.04rem; font-weight: 500; color: var(--fg-secondary); }
.nav-link {
  display: inline-flex; align-items: center; gap: 5px; min-block-size: var(--target-size);
  padding: 4px 10px; border-radius: var(--radius-sm); color: var(--fg-secondary);
  text-decoration: none; font-size: 0.85rem; font-weight: 500; border: 1px solid transparent;
}
.nav-link:hover { background: var(--subtle); color: var(--fg); }
.nav-link[aria-current="page"] { background: var(--surface); border-color: var(--border-strong); color: var(--fg); font-weight: 600; }
.theme-toggle { padding: 4px 8px; color: var(--fg-secondary); }
.theme-toggle:hover { color: var(--fg); }
.theme-icon { display: inline-flex; align-items: center; justify-content: center; }
.theme-icon-light, .theme-label-light { display: none; }
@media (prefers-color-scheme: dark) {
  html:not([data-theme="light"]) :is(.theme-icon-dark, .theme-label-dark) { display: none; }
  html:not([data-theme="light"]) :is(.theme-icon-light, .theme-label-light) { display: inline-flex; }
}
html[data-theme="dark"] :is(.theme-icon-dark, .theme-label-dark) { display: none; }
html[data-theme="dark"] :is(.theme-icon-light, .theme-label-light) { display: inline-flex; }
main { max-width: 860px; margin: 0 auto; padding: 22px 16px 64px; }
main.popup-main { max-width: 540px; padding: 16px 14px 32px; }
.jump-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; }
.jump-link {
  display: inline-flex; align-items: center; min-block-size: 28px; padding: 3px 11px;
  border-radius: 999px; border: 1px solid var(--border); background: var(--surface);
  color: var(--fg-secondary); font-size: 0.8rem; font-weight: 500; text-decoration: none;
}
.jump-link:hover { background: var(--subtle); color: var(--fg); }
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card); padding: 18px 20px; margin-bottom: 14px; scroll-margin-top: 72px;
}
.card h2 { margin: 0 0 8px; font-size: 1.15rem; }
.card-head { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
.card-head h2 { margin: 0; }
.muted { color: var(--muted); font-size: 0.86rem; }
.mono { font-size: 0.83rem; word-break: break-all; }
.metric-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
.metric-box { background: var(--sidebar); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 10px 12px; }
.metric-label { font-size: 0.76rem; color: var(--muted); }
.metric-val { font-family: var(--font-serif); font-size: 1.35rem; font-weight: 500; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.badge {
  display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px; white-space: nowrap;
  font-size: 0.74rem; font-weight: 600; background: var(--subtle); border: 1px solid var(--border); color: var(--fg-secondary);
}
.badge-card { color: var(--danger); border-color: var(--danger); background: var(--danger-soft); }
.badge-login { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
.badge-ok { color: var(--ok); border-color: var(--ok); background: var(--ok-soft); }
.row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.row-between { justify-content: space-between; }
.stack { display: flex; flex-direction: column; gap: 12px; }
.pending-item { justify-content: space-between; padding: 11px 12px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg); }
label { display: block; font-size: 0.86rem; font-weight: 550; margin-bottom: 4px; color: var(--fg-secondary); }
input[type="text"], input[type="password"], input[type="search"], select {
  width: 100%; min-block-size: max(38px, var(--target-size)); padding: 8px 12px;
  border-radius: var(--radius-sm); border: 1px solid var(--border-strong);
  background: var(--bg); color: var(--fg); font: inherit; font-size: 0.92rem;
}
:is(input:not([type="checkbox"], [type="radio"], [type="range"]), select, textarea):user-invalid {
  border-color: var(--danger); background: color-mix(in srgb, var(--danger) 5%, var(--bg)); outline-color: var(--danger);
}
.input-compact { max-width: 280px; }
.iris-native-select, .iris-native-select::picker(select) { appearance: base-select; }
.iris-native-select {
  display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
  background: var(--surface); cursor: pointer; transition: border-color 140ms ease, background-color 140ms ease;
}
.iris-native-select:hover { background: var(--hover); }
.iris-native-select > button { all: unset; display: inline-flex; align-items: center; gap: 0.4rem; flex: 1 1 auto; min-inline-size: 0; overflow: hidden; }
.iris-native-select selectedcontent { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.iris-native-select::picker-icon { color: var(--muted); transition: transform 220ms cubic-bezier(0.16, 1, 0.3, 1); }
.iris-native-select:open::picker-icon { transform: rotate(180deg); }
.iris-native-select optgroup { padding: 0.28rem 0 0; font-size: 0.72rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
.iris-native-select optgroup + optgroup { margin-top: 0.25rem; border-top: 1px solid var(--border); }
.iris-native-select option {
  display: flex; align-items: center; gap: 0.45rem; padding: 0.44rem 0.6rem; border-radius: var(--radius-sm);
  color: var(--fg); font-size: 0.88rem; font-weight: 450; text-transform: none; letter-spacing: normal; cursor: pointer;
}
.iris-native-select option:hover { background: var(--hover); }
.iris-native-select option:checked { font-weight: 600; background: var(--accent-soft); color: var(--fg); }
.iris-native-select option::checkmark { color: var(--accent); font-weight: 600; }
.iris-native-select::picker(select) {
  background: var(--surface); color: var(--fg); border: 1px solid var(--border-strong); border-radius: var(--radius-md);
  box-shadow: var(--shadow-popover); padding: 0.3rem; margin-block: 0.25rem;
  min-inline-size: anchor-size(width); max-inline-size: min(520px, calc(100vw - 2rem)); max-block-size: min(320px, 55dvh);
  overflow-y: auto; opacity: 0; transform: translateY(-4px) scale(0.98);
}
.iris-native-select:open::picker(select) { opacity: 1; transform: translateY(0) scale(1); }
@starting-style {
  .iris-native-select:open::picker(select) { opacity: 0; transform: translateY(-4px) scale(0.98); }
}
@media (prefers-reduced-motion: no-preference) {
  .iris-native-select::picker(select) {
    transition: display 180ms, overlay 180ms, opacity 180ms ease, transform 220ms cubic-bezier(0.16, 1, 0.3, 1);
    transition-behavior: allow-discrete;
  }
}
.iris-native-switch { accent-color: var(--accent); margin: 0; cursor: pointer; flex: none; }
.iris-native-switch:disabled { opacity: 0.45; cursor: not-allowed; }
@supports not ((hanging-punctuation: first) and (transition-behavior: allow-discrete)) {
  .iris-native-switch {
    appearance: none; display: inline-flex; align-items: center; inline-size: 38px; block-size: 22px;
    padding: 2px; border: 1px solid var(--border-strong); border-radius: 999px;
    background: var(--subtle); transition: background-color 160ms ease, border-color 160ms ease;
  }
  .iris-native-switch::before {
    content: ""; inline-size: 16px; block-size: 16px; border-radius: 999px;
    background: #ffffff; box-shadow: 0 1px 2px rgb(0 0 0 / 0.28); transition: translate 180ms ease;
  }
  .iris-native-switch:checked { background: var(--accent); border-color: var(--accent); }
  .iris-native-switch:checked::before { translate: 16px; background: var(--accent-fg); }
  .iris-native-switch:dir(rtl):checked::before { translate: -16px; }
}
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  min-block-size: var(--target-size); min-inline-size: var(--target-size); padding: 7px 14px;
  border-radius: var(--radius-sm); border: 1px solid var(--border-strong);
  background: var(--surface); color: var(--fg); font: inherit; font-size: 0.88rem;
  font-weight: 550; text-decoration: none; cursor: pointer;
}
.btn:hover:not(:disabled) { background: var(--subtle); }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.btn-primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); }
.btn-primary:hover:not(:disabled) { filter: brightness(1.06); background: var(--accent); }
.btn-danger { color: var(--danger); border-color: var(--danger); background: transparent; }
.btn-danger:hover:not(:disabled) { background: var(--danger-soft); }
.btn-confirming, .btn[data-confirm-armed="1"], .btn[data-confirm-armed="true"] {
  background: var(--danger); border-color: var(--danger); color: var(--danger-fg);
  font-weight: 650; box-shadow: 0 0 0 3px var(--danger-soft);
}
.btn-confirming:hover:not(:disabled), .btn[data-confirm-armed="1"]:hover:not(:disabled), .btn[data-confirm-armed="true"]:hover:not(:disabled) { background: var(--danger); filter: brightness(0.96); }
.btn-sm { min-block-size: 28px; padding: 4px 10px; font-size: 0.8rem; }
.status-banner {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 10px 14px; margin-bottom: 14px; border-radius: var(--radius-md);
  background: var(--surface); border: 1px solid var(--border-strong); color: var(--fg);
  font-size: 0.88rem; box-shadow: var(--shadow-card);
}
.status-banner[hidden], .empty-filter-note[hidden], .cross-domain-note[hidden] { display: none; }
.status-banner.ok, .status-banner[data-tone="ok"], .status-banner[data-tone="success"] { border-color: var(--ok); background: var(--ok-soft); color: var(--ok); }
.status-banner.err, .status-banner.is-error, .status-banner.danger, .status-banner[data-tone="err"], .status-banner[data-tone="danger"] { border-color: var(--danger); background: var(--danger-soft); color: var(--danger); }
.status-banner.warn, .status-banner[data-tone="warn"] { border-color: var(--warn); background: var(--warn-soft); color: var(--warn); }
.status { padding: 10px 12px; border-radius: var(--radius-md); background: var(--sidebar); border: 1px solid var(--border); font-size: 0.88rem; display: none; }
.status.visible { display: block; }
.status.err { border-color: var(--danger); background: var(--danger-soft); color: var(--danger); }
.status.ok { border-color: var(--ok); background: var(--ok-soft); color: var(--ok); }
.status.warn { border-color: var(--warn); background: var(--warn-soft); color: var(--warn); }
.empty-filter-note { margin: 6px 0 0; font-size: 0.84rem; font-style: italic; }
.cross-domain-note { margin: 6px 0 0; padding: 8px 11px; border-radius: var(--radius-sm); border: 1px solid var(--warn); background: var(--warn-soft); color: var(--warn); font-size: 0.83rem; line-height: 1.45; }
.picker-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.token-row { display: none; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 12px; border-radius: var(--radius-md); background: var(--code); border: 1px solid var(--ok); }
.token-row.visible { display: flex; }
.token-code { flex: 1 1 260px; color: var(--ok); user-select: all; }
.copy-wrap { position: relative; display: inline-flex; align-items: center; gap: 6px; }
.copy-tip { font-size: 0.78rem; color: var(--ok); opacity: 0; transition: opacity 0.15s ease; }
.copy-btn[data-copied] + .copy-tip { opacity: 1; }
.copy-btn[data-failed] + .copy-tip { opacity: 1; color: var(--danger); }
.table-wrap { overflow-x: auto; max-inline-size: 100%; border-radius: var(--radius-sm); }
table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 0.86rem; }
th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--border); vertical-align: middle; }
th { color: var(--muted); font-weight: 600; font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.04em; background: var(--surface); white-space: nowrap; }
tbody tr:hover td { background: var(--hover); }
.checkbox-row { display: flex; align-items: center; gap: 8px; font-size: 0.9rem; cursor: pointer; }
.checkbox-row input { width: auto; min-block-size: 18px; min-inline-size: 18px; }
@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none !important; }
  .copy-tip, .iris-native-select::picker(select), .iris-native-select::picker-icon, .iris-native-switch, .iris-native-switch::before { transition: none; }
}
`;
