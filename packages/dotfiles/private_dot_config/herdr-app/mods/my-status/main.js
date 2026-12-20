import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  spaces,
  agents,
  theme,
  run,
  window,
  shared,
  setShared,
  props,
  openOverlay,
  closeOverlay,
} from "herdr";

// Brim quotas (my-agents polls them into "brim.quotas"): one program icon each, in
// Brim's order, with a dot for headroom. Red only on evidence, the same rule as hiding
// ("brim.exhausted"); a provider at its limit fades. The numbers show on hover.
// One color each: the app's own glyphs, or this mod's single-color copies of its
// full-color pictures (the app rewrites icons/).
const ICON = {
  "claude-code": "mods/my-status/icons/claude.svg",
  codex: "mods/my-status/icons/codex.svg",
  antigravity: "mods/my-status/icons/antigravity.svg",
  "antigravity-gemini": "mods/my-status/icons/antigravity.svg",
  "antigravity-3p": "mods/my-status/icons/antigravity.svg",
  grok: "icons/grok.svg",
  kimi: "mods/my-status/icons/kimi.svg",
  muse: "icons/muse.svg",
};
const pct = (n) => `${Math.round(n)}%`;
function poolLine(p) {
  if (!p.available && p.reason) return `${p.name}: ${p.reason}`;
  const parts = [];
  if (p.budgetUsed != null)
    parts.push(`${p.budgetKind ?? "budget"} ${pct(p.budgetUsed)}`);
  if (p.fiveHourUsed != null) parts.push(`5h ${pct(p.fiveHourUsed)}`);
  if (p.budgetResetsIn) parts.push(`resets ${p.budgetResetsIn}`);
  return `${p.name}: ${parts.join(" · ") || "available"}`;
}

// What Brim knows about a provider, one line each: the hover card's lines.
function details(q, out) {
  const windowLines =
    Array.isArray(q.windows) && q.windows.length > 0
      ? q.windows.map(
          (w) =>
            `${w.id}: ${w.used == null ? "unknown" : pct(w.used)} used${w.resetsAt ? ` · resets ${w.resetsAt}` : ""}`,
        )
      : null;
  const poolLines =
    Array.isArray(q.pools) && q.pools.length > 0 ? q.pools.map(poolLine) : null;
  return [
    q.accountLabel && `Account: ${q.accountLabel}`,
    q.plan && `Plan: ${q.plan}`,
    ...(windowLines ??
      poolLines ?? [
        q.fiveHourUsed != null && `5-hour: ${pct(q.fiveHourUsed)} used`,
        q.budgetUsed != null &&
          `${q.budgetKind === "monthly" ? "Monthly" : q.budgetKind === "weekly" ? "Weekly" : "Budget"}: ${pct(q.budgetUsed)} used`,
        q.budgetResetsIn && `Resets in ${q.budgetResetsIn}`,
      ]),
    out && `At limit: ${out.reason}`,
    !out && q.reason && `Brim: ${q.reason}`,
    q.snapshotAge && `Snapshot ${q.snapshotAge}`,
  ].filter(Boolean);
}
const headroom = (q, out, t) => {
  const used = [q.fiveHourUsed, q.budgetUsed].filter((n) => n != null);
  const partialLimit =
    Array.isArray(q.pools) && q.pools.some((p) => !p.available);
  return out
    ? t.blocked
    : !used.length
      ? t.dim
      : partialLimit || Math.max(...used) >= 80
        ? t.working
        : t.done;
};

function toggleProviderFilter(provider) {
  const hidden = new Set(
    Array.isArray(shared("agents.providerHidden"))
      ? shared("agents.providerHidden")
      : [],
  );
  const auto = new Set(
    Array.isArray(shared("brim.autoHidden")) ? shared("brim.autoHidden") : [],
  );
  if (hidden.has(provider)) hidden.delete(provider);
  else hidden.add(provider);
  auto.delete(provider);
  setShared("agents.providerHidden", [...hidden]);
  setShared("brim.autoHidden", [...auto]);
}

function isProviderHidden(provider) {
  const hidden = shared("agents.providerHidden");
  return Array.isArray(hidden) && hidden.includes(provider);
}

function chip(q, t, out, onHover, onMove) {
  const pic = ICON[q.provider]
    ? svg(ICON[q.provider]).size(15).text_color(t.muted)
    : div()
        .size(15)
        .rounded(4)
        .bg(t.raised)
        .text_size(8.5)
        .font_semibold()
        .text_color(t.muted)
        .flex()
        .items_center()
        .justify_center()
        .child(q.displayName.slice(0, 2));
  return div()
    .id(`quota-${q.provider}`)
    .flex_none()
    .p(3)
    .rounded(5)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_move((e) => onMove(q, e))
    .on_hover((h, cx) => onHover(q, h, cx))
    .on_click(() => toggleProviderFilter(q.provider))
    .child(
      div()
        .relative()
        .size(15)
        .child(
          div()
            .size_full()
            .when(Boolean(out), (el) => el.opacity(0.4))
            .child(pic),
        )
        .child(
          div()
            .absolute()
            .bottom(-2)
            .right(-3)
            .size(7)
            .rounded(4)
            .border(1.5)
            .border_color(t.chrome)
            .bg(headroom(q, out, t)),
        ),
    );
}

// The hover card: this mod again, as a window strictly above the bar (the shell's
// tooltip shows no multi-line label here). Closes on outside click, click, or hover exit.
function card(provider, t) {
  const overlay = props().overlay;
  const q = (shared("brim.quotas") ?? []).find((k) => k.provider === provider);
  if (!q) {
    closeOverlay(overlay);
    return div();
  }
  const out = (shared("brim.exhausted") ?? {})[provider];
  return v_flex()
    .id("quota-card")
    .size_full()
    .p(10)
    .gap(3)
    .bg(t.popover)
    .text_size(12)
    .text_color(t.muted)
    .cursor_pointer()
    .on_mouse_down_out(() => closeOverlay(overlay))
    .on_hover((h) => {
      if (!h) closeOverlay(overlay);
    })
    .on_click(() => {
      toggleProviderFilter(provider);
      closeOverlay(overlay);
    })
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .pb(2)
        .child(
          div()
            .size(7)
            .rounded(4)
            .flex_none()
            .bg(headroom(q, out, t)),
        )
        .child(
          div().font_semibold().text_color(t.foreground).child(q.displayName),
        ),
    )
    .children(details(q, out).map((line) => div().child(line)))
    .child(
      div()
        .pt(3)
        .text_color(t.dim)
        .child(
          `Click to ${isProviderHidden(provider) ? "show" : "hide"} ${q.displayName} chats`,
        ),
    );
}
const CARD_W = 248;

function estimatedCardHeight(lines) {
  const wrapped = lines.reduce(
    (sum, line) => sum + Math.max(1, Math.ceil(String(line).length / 26)),
    0,
  );
  return 74 + wrapped * 20;
}

const BACKPRESSURE_KEY = "herdr.backpressure";
const BACKPRESSURE_WARN = { inFlight: 6, waiting: 3, total: 10 };
const BACKPRESSURE_HIGH = { inFlight: 10, waiting: 5, total: 14 };

export function backpressureSummary(list, overrides = {}, spaceCount = 0) {
  const safeList = Array.isArray(list) ? list : [];
  const safeOverrides =
    overrides && typeof overrides === "object" ? overrides : {};
  const listedAddrs = new Set(safeList.map((a) => a.address));
  let working = 0;
  let waiting = 0;
  let done = 0;
  for (const a of safeList) {
    const s = safeOverrides[a.address] ?? a.status;
    if (s === "working") working++;
    else if (s === "blocked") waiting++;
    else if (s === "done") done++;
  }
  for (const [addr, s] of Object.entries(safeOverrides)) {
    if (!listedAddrs.has(addr) && s === "blocked") waiting++;
  }
  const inFlight = working + waiting + done;
  const total = safeList.length;
  const level =
    inFlight >= BACKPRESSURE_HIGH.inFlight ||
    waiting >= BACKPRESSURE_HIGH.waiting ||
    total >= BACKPRESSURE_HIGH.total
      ? "high"
      : inFlight >= BACKPRESSURE_WARN.inFlight ||
          waiting >= BACKPRESSURE_WARN.waiting ||
          total >= BACKPRESSURE_WARN.total
        ? "warn"
        : null;
  if (!level) return { level: null, inFlight, working, waiting, done, total };
  const parts = [
    working > 0 && `${working} working`,
    waiting > 0 && `${waiting} waiting`,
    done > 0 && `${done} done`,
  ].filter(Boolean);
  const breakdown = parts.join(", ") || `${total} active`;
  const where = spaceCount > 0 ? ` across ${spaceCount} spaces` : "";
  const title = level === "high" ? "Backpressure" : "High WIP";
  const advice =
    level === "high"
      ? "finish or review existing work before starting new tasks"
      : "consider finishing existing work before starting new tasks";
  return {
    level,
    inFlight,
    working,
    waiting,
    done,
    total,
    badge: `${title} · ${inFlight} in flight`,
    banner: `${title}: ${inFlight} in flight (${breakdown}) — ${advice}.`,
    detail: `${title}: ${breakdown} (${total} agents${where}) — ${advice}`,
  };
}

export default class WorkspaceStatus extends View {
  init() {
    if (props()?.card) return;
    this.pos = { x: 0, y: 0 };
    this.barTop = null;
    this.chipBounds = {};
    this.card = null;
    this.cardFor = null;
    this.leaveSeq = 0;
    // Close any card left open by an earlier build that still watched shared state.
    if (shared("my-status.card") != null) setShared("my-status.card", null);

    this.dismiss = () => {
      this.leaveSeq++;
      if (!this.card) return;
      closeOverlay(this.card);
      this.card = null;
      this.cardFor = null;
    };

    this.onChipMove = (q, e) => {
      this.pos = e.position;
      if (e.bounds) this.chipBounds[q.provider] = e.bounds;
    };

    this.onHover = (q, h, cx) => {
      if (h) {
        this.leaveSeq++;
        if (this.card && this.cardFor === q.provider) return;
        if (this.card) closeOverlay(this.card);
        const lines = details(q, (shared("brim.exhausted") ?? {})[q.provider]);
        const height = estimatedCardHeight(lines);
        const bounds = this.chipBounds[q.provider];
        const anchorRight = bounds
          ? bounds.origin.x + bounds.size.width
          : this.pos.x + 12;
        const topEdge =
          this.barTop ?? (bounds ? bounds.origin.y - 4 : this.pos.y - 18);
        const at = {
          x: Math.max(8, Math.round(anchorRight - CARD_W + 12)),
          y: Math.max(8, Math.round(topEdge - height - 14)),
        };
        this.card = openOverlay({
          mod: "my-status",
          kind: "window",
          props: { card: q.provider },
          width: CARD_W,
          at,
        });
        this.cardFor = q.provider;
      } else if (this.cardFor === q.provider) {
        const seq = ++this.leaveSeq;
        cx.timer.after(60, () => {
          if (this.leaveSeq === seq) this.dismiss();
        });
      }
    };
  }

  async close() {
    if (this.dismiss) this.dismiss();
  }

  render() {
    const t = theme();
    if (props()?.card) return card(props().card, t);
    if (!window()?.active && this.card) this.dismiss();
    const allSpaces = spaces();
    const space = allSpaces.find((s) => s.active);
    const list = agents();
    const rawOverrides = shared("agents.effectiveStatus");
    const overrides =
      rawOverrides && typeof rawOverrides === "object" ? rawOverrides : {};
    const bp = backpressureSummary(list, overrides, allSpaces.length);
    const needs = bp.waiting;
    if (
      JSON.stringify(bp) !== JSON.stringify(shared(BACKPRESSURE_KEY) ?? null)
    ) {
      setShared(BACKPRESSURE_KEY, bp);
    }
    const label = (icon, text) =>
      h_flex()
        .gap(6)
        .items_center()
        .child(svg(`mods/workspace-chrome/${icon}.svg`).size(13))
        .child(text);
    const quotas = shared("brim.quotas") ?? [];
    const limits = shared("brim.exhausted") ?? {};
    return h_flex()
      .id("status-root")
      .on_mouse_move((e) => {
        this.pos = e.position;
        if (e.bounds) this.barTop = e.bounds.origin.y;
      })
      .on_hover((h) => {
        if (!h) this.dismiss();
      })
      .size_full()
      .px(14)
      .gap(16)
      .items_center()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.8)
      .text_color(t.muted)
      .child(
        h_flex()
          .id("status-info")
          .gap(16)
          .items_center()
          .on_mouse_move(() => this.dismiss())
          .child(
            label(
              space?.machine ? "server" : "monitor",
              space?.machine ?? "This computer",
            ),
          )
          .when(Boolean(space?.branch), (el) =>
            el.child(label("branch", space.branch)),
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().size(6).rounded(3).bg(t.dim))
              .child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
              .when(needs > 0, (el) =>
                el.child(
                  div().text_color(t.blocked).child(`· ${needs} waiting`),
                ),
              ),
          )
          .when(Boolean(bp.level), (el) => {
            const color = bp.level === "high" ? t.blocked : t.working;
            return el.child(
              h_flex()
                .id("backpressure-warning")
                .gap(5)
                .px(7)
                .py(1.5)
                .rounded(999)
                .border(1)
                .border_color(color)
                .text_size(11)
                .font_semibold()
                .text_color(color)
                .tooltip(bp.detail)
                .child(div().size(6).rounded(3).bg(color))
                .child(bp.badge),
            );
          }),
      )
      .child(
        div()
          .id("status-spacer")
          .flex_1()
          .h_full()
          .on_mouse_move(() => this.dismiss()),
      )
      .when(quotas.length > 0, (el) =>
        el.child(
          h_flex()
            .id("quota-strip")
            .gap(3)
            .items_center()
            .on_hover((h) => {
              if (!h) this.dismiss();
            })
            .children(
              quotas.map((q) =>
                chip(q, t, limits[q.provider], this.onHover, this.onChipMove),
              ),
            ),
        ),
      )
      .child(
        div()
          .id("palette")
          .px(6)
          .py(2)
          .rounded(4)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Open command palette")
          .on_mouse_move(() => this.dismiss())
          .on_click(() => {
            this.dismiss();
            run("app.palette");
          })
          .child(
            `${window()?.platform === "macos" ? "⌘" : "Ctrl"} Shift P  commands`,
          ),
      );
  }
}
