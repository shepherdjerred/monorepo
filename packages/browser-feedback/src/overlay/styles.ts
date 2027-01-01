/**
 * Encapsulated Shadow DOM stylesheet for the in-page overlay.
 * Reuses @shepherdjerred/console-ui light/dark tokens and follows modern
 * native <dialog> scroll containment and top-layer rules.
 */
export const OVERLAY_CSS = `
:host {
  all: initial;
  color-scheme: light dark;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-size: 13px;
  line-height: 1.45;
  --bf-bg: #ecede6;
  --bf-panel: #ffffff;
  --bf-head: #f8f8f4;
  --bf-hover: #f6f6f1;
  --bf-active: #dcded3;
  --bf-ink: #1a1b18;
  --bf-ink-2: #3f413b;
  --bf-muted: #5a5c53;
  --bf-line: #dfe0d7;
  --bf-accent: #176b4d;
  --bf-on-accent: #ffffff;
  --bf-ok: #17703b;
  --bf-ok-soft: #e8f3ed;
  --bf-warn: #895700;
  --bf-warn-soft: #f8f1e6;
  --bf-err: #b72d26;
  --bf-err-soft: #faebea;
  --bf-stage: #171816;
  accent-color: var(--bf-accent);
}
@media (prefers-color-scheme: dark) {
  :host {
    --bf-bg: #111210;
    --bf-panel: #191a18;
    --bf-head: #1e201d;
    --bf-hover: #20221f;
    --bf-active: #242622;
    --bf-ink: #ecede8;
    --bf-ink-2: #cbccc5;
    --bf-muted: #a2a49a;
    --bf-line: #2a2c28;
    --bf-accent: #4cc393;
    --bf-on-accent: #0c1410;
    --bf-ok: #6fd08c;
    --bf-ok-soft: #27372b;
    --bf-warn: #f0b84a;
    --bf-warn-soft: #3b3320;
    --bf-err: #ff7f76;
    --bf-err-soft: #3e2a27;
    --bf-stage: #0d0e0c;
  }
}
*, *::before, *::after { box-sizing: border-box; }
.bf-area-backdrop {
  position: fixed; inset: 0; z-index: 2147483646;
  cursor: crosshair; user-select: none; background: rgb(10 12 10 / 0.35);
}
.bf-area-box {
  position: fixed; border: 2px solid var(--bf-accent);
  box-shadow: 0 0 0 9999px rgb(10 12 10 / 0.5); pointer-events: none;
}
.bf-area-hud {
  position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
  display: inline-flex; align-items: center; gap: 10px;
  padding: 8px 14px; border-radius: 999px;
  background: var(--bf-panel); color: var(--bf-ink);
  border: 1px solid var(--bf-line); box-shadow: 0 8px 28px rgb(0 0 0 / 0.3);
  font-size: 12.5px; font-weight: 500; pointer-events: auto;
}
.bf-area-dim {
  position: fixed; padding: 2px 7px; border-radius: 4px;
  background: #111210; color: #ecede8; pointer-events: none;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px;
}
dialog.bf-dialog {
  padding: 0; border: 1px solid var(--bf-line); border-radius: 12px;
  background: var(--bf-panel); color: var(--bf-ink);
  box-shadow: 0 24px 64px rgb(0 0 0 / 0.45);
  max-width: calc(100vw - 32px); max-height: calc(100vh - 32px); overflow: hidden;
}
dialog.bf-dialog[open] { display: flex; flex-direction: column; }
dialog.bf-dialog[data-size="editor"] {
  width: min(1240px, calc(100vw - 32px));
  height: min(820px, calc(100vh - 32px));
}
dialog.bf-dialog[data-size="compact"] {
  width: min(560px, calc(100vw - 32px));
  max-height: min(760px, calc(100vh - 32px));
}
dialog.bf-dialog:modal { overscroll-behavior: contain; }
dialog.bf-dialog::backdrop {
  background: rgb(10 12 10 / 0.58);
  overflow: hidden; overscroll-behavior: contain;
}
.bf-header {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 14px; background: var(--bf-head);
  border-bottom: 1px solid var(--bf-line); flex-shrink: 0;
}
.bf-header-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.bf-dialog-title { margin: 0; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
.bf-pill {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 500;
}
.bf-pill[data-tone="ok"] { background: var(--bf-ok-soft); color: var(--bf-ok); }
.bf-pill[data-tone="warn"] { background: var(--bf-warn-soft); color: var(--bf-warn); }
.bf-close-guard {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 8px 14px; background: var(--bf-warn-soft); color: var(--bf-warn);
  border-bottom: 1px solid var(--bf-line); font-size: 12.5px;
}
.bf-editor-body {
  display: grid; grid-template-columns: minmax(0, 1fr) 360px; flex: 1; min-height: 0;
}
@media (max-width: 860px) {
  .bf-editor-body { grid-template-columns: 1fr; overflow-y: auto; }
}
.bf-stage-col {
  display: flex; flex-direction: column; min-width: 0; min-height: 0;
  background: var(--bf-stage); border-right: 1px solid var(--bf-line);
}
.bf-toolbar {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
  padding: 8px 12px; background: var(--bf-head);
  border-bottom: 1px solid var(--bf-line); flex-shrink: 0;
}
.bf-tool-group {
  display: inline-flex; align-items: center; gap: 3px;
  padding-right: 8px; margin-right: 4px; border-right: 1px solid var(--bf-line);
}
.bf-tool-group:last-child { border-right: none; padding-right: 0; margin-right: 0; }
.bf-tool-btn {
  display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 8px;
  border: 1px solid transparent; border-radius: 6px; background: transparent;
  color: var(--bf-ink); cursor: pointer; font: inherit; font-size: 12px; font-weight: 500;
}
.bf-tool-btn:hover { background: var(--bf-hover); }
.bf-tool-btn[aria-pressed="true"] { background: var(--bf-accent); color: var(--bf-on-accent); }
.bf-tool-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.bf-color-swatch {
  width: 20px; height: 20px; border-radius: 50%;
  border: 2px solid transparent; cursor: pointer; padding: 0;
}
.bf-color-swatch[aria-pressed="true"] {
  border-color: var(--bf-ink); box-shadow: 0 0 0 2px var(--bf-panel) inset;
}
.bf-canvas-wrap {
  position: relative; flex: 1; min-height: 240px;
  display: flex; align-items: center; justify-content: center; padding: 16px; overflow: auto;
}
.bf-canvas-frame {
  position: relative; display: inline-block; line-height: 0;
  box-shadow: 0 12px 32px rgb(0 0 0 / 0.45); border-radius: 4px; overflow: hidden;
}
.bf-canvas {
  display: block; max-width: 100%; max-height: calc(100vh - 210px);
  width: auto; height: auto; cursor: crosshair; touch-action: none;
}
.bf-inline-text-editor {
  position: absolute; display: flex; gap: 4px; padding: 4px; border-radius: 6px;
  background: var(--bf-panel); border: 1px solid var(--bf-accent);
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.35); z-index: 4;
}
.bf-inline-text-editor input {
  width: 180px; padding: 4px 6px; border: 1px solid var(--bf-line); border-radius: 4px;
  background: var(--bf-bg); color: var(--bf-ink); font: inherit; font-size: 12px;
}
.bf-composer { display: flex; flex-direction: column; min-height: 0; background: var(--bf-panel); }
.bf-composer-scroll {
  flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 12px;
}
.bf-field { display: flex; flex-direction: column; gap: 4px; }
.bf-field label { font-size: 11.5px; font-weight: 600; color: var(--bf-muted); }
.bf-input, .bf-textarea, .bf-select {
  width: 100%; padding: 7px 9px; border: 1px solid var(--bf-line); border-radius: 6px;
  background: var(--bf-bg); color: var(--bf-ink); font: inherit;
}
.bf-textarea { min-height: 84px; resize: vertical; }
.bf-input:focus-visible, .bf-textarea:focus-visible, .bf-select:focus-visible,
.bf-btn:focus-visible, .bf-tool-btn:focus-visible {
  outline: 2px solid var(--bf-accent); outline-offset: 1px;
}
.bf-meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.bf-pin-list {
  display: flex; flex-direction: column; gap: 6px; padding: 10px;
  border: 1px solid var(--bf-line); border-radius: 8px; background: var(--bf-head);
}
.bf-pin-list-head { font-size: 11.5px; font-weight: 600; color: var(--bf-muted); }
.bf-pin-row { display: flex; align-items: center; gap: 6px; }
.bf-pin-badge {
  width: 22px; height: 22px; border-radius: 50%; color: #ffffff;
  font-size: 11px; font-weight: 700; display: inline-flex;
  align-items: center; justify-content: center; flex-shrink: 0;
}
.bf-trace-box {
  border: 1px solid var(--bf-line); border-radius: 8px; background: var(--bf-head);
  padding: 10px; display: flex; flex-direction: column; gap: 8px;
}
.bf-check-row {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; font-size: 12.5px;
}
.bf-check-row label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
.bf-trace-details summary { cursor: pointer; font-size: 11.5px; color: var(--bf-muted); user-select: none; }
.bf-trace-pre {
  margin: 6px 0 0; padding: 8px; border-radius: 6px;
  background: var(--bf-bg); border: 1px solid var(--bf-line);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px;
  max-height: 140px; overflow: auto; white-space: pre-wrap; word-break: break-word;
}
.bf-alert { padding: 8px 10px; border-radius: 6px; font-size: 12px; }
.bf-alert[data-tone="err"] { background: var(--bf-err-soft); color: var(--bf-err); }
.bf-alert[data-tone="warn"] { background: var(--bf-warn-soft); color: var(--bf-warn); }
.bf-alert[data-tone="ok"] { background: var(--bf-ok-soft); color: var(--bf-ok); }
.bf-composer-footer {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 10px 14px; background: var(--bf-head);
  border-top: 1px solid var(--bf-line); flex-shrink: 0;
}
.bf-btn-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.bf-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: 30px; padding: 0 11px; border: 1px solid var(--bf-line); border-radius: 6px;
  background: var(--bf-panel); color: var(--bf-ink); cursor: pointer;
  font: inherit; font-size: 12.5px; font-weight: 500; text-decoration: none;
}
.bf-btn:hover { background: var(--bf-hover); }
.bf-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.bf-btn[data-variant="primary"] {
  background: var(--bf-accent); border-color: var(--bf-accent); color: var(--bf-on-accent);
}
.bf-btn[data-variant="danger"] {
  background: var(--bf-err); border-color: var(--bf-err); color: #ffffff;
}
.bf-success-card { padding: 20px; display: flex; flex-direction: column; gap: 12px; }
.bf-success-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 15px; font-weight: 700; color: var(--bf-accent);
}
`;
