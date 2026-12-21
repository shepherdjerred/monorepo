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

import {
  ICON,
  details,
  estimatedCardHeight,
  headroom,
  readGatewayKey,
} from "./quota-card.js";

// Gateway quotas (my-agents polls them into "gateway.quotas"): one program icon each, in
// gateway order, with a dot for headroom. Red only on evidence, the same rule as hiding
// ("gateway.exhausted"); a provider at its limit fades. The numbers show on hover.
const readGw = (key, legacy, fallback) =>
  readGatewayKey(shared, key, legacy, fallback);

function toggleProviderFilter(provider) {
  const hidden = new Set(
    Array.isArray(shared("agents.providerHidden"))
      ? shared("agents.providerHidden")
      : [],
  );
  const rawAuto = readGw("gateway.autoHidden", "brim.autoHidden", []);
  const auto = new Set(Array.isArray(rawAuto) ? rawAuto : []);
  if (hidden.has(provider)) hidden.delete(provider);
  else hidden.add(provider);
  auto.delete(provider);
  setShared("agents.providerHidden", [...hidden]);
  setShared("gateway.autoHidden", [...auto]);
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
  const q = (readGw("gateway.quotas", "brim.quotas", []) ?? []).find(
    (k) => k.provider === provider,
  );
  if (!q) {
    closeOverlay(overlay);
    return div();
  }
  const out = (readGw("gateway.exhausted", "brim.exhausted", {}) ?? {})[
    provider
  ];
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

const BACKPRESSURE_KEY = "herdr.backpressure";
const BACKPRESSURE_WARN = { inFlight: 6, waiting: 3, total: 10 };
const BACKPRESSURE_HIGH = { inFlight: 10, waiting: 5, total: 14 };

export function backpressureSummary(
  list,
  overrides = {},
  spaceCount = 0,
  fleetGraph = null,
) {
  const safeList = Array.isArray(list) ? list : [];
  const safeOverrides =
    overrides && typeof overrides === "object" ? overrides : {};
  const listedAddrs = new Set(safeList.map((a) => a.address));
  let working = 0,
    waiting = 0,
    done = 0,
    extraWorking = 0,
    extraWaiting = 0;
  for (const a of safeList) {
    const s = safeOverrides[a.address] ?? a.status;
    if (s === "working") working++;
    else if (s === "blocked") waiting++;
    else if (s === "done") done++;
  }
  for (const [addr, s] of Object.entries(safeOverrides)) {
    if (!listedAddrs.has(addr) && s === "blocked") waiting++;
  }
  for (const item of Array.isArray(fleetGraph?.items) ? fleetGraph.items : []) {
    if (item?.hcAddress && listedAddrs.has(item.hcAddress)) continue;
    if (item?.status === "active") extraWorking++;
    else if (item?.status === "blocked") extraWaiting++;
  }
  const total = safeList.length;
  const fleetLive = Math.max(
    total,
    typeof fleetGraph?.liveCount === "number" ? fleetGraph.liveCount : 0,
  );
  const fleetSubagents =
    typeof fleetGraph?.subagentCount === "number"
      ? fleetGraph.subagentCount
      : 0;
  const allWorking = working + extraWorking;
  const allWaiting = waiting + extraWaiting;
  const inFlight = allWorking + allWaiting + done;
  const level =
    inFlight >= BACKPRESSURE_HIGH.inFlight ||
    allWaiting >= BACKPRESSURE_HIGH.waiting ||
    fleetLive >= BACKPRESSURE_HIGH.total
      ? "high"
      : inFlight >= BACKPRESSURE_WARN.inFlight ||
          allWaiting >= BACKPRESSURE_WARN.waiting ||
          fleetLive >= BACKPRESSURE_WARN.total
        ? "warn"
        : null;
  const base = {
    level,
    inFlight,
    working: allWorking,
    waiting: allWaiting,
    done,
    total,
    fleetLive,
    fleetSubagents,
  };
  if (!level) return base;
  const breakdown =
    [
      allWorking > 0 && `${allWorking} working`,
      allWaiting > 0 && `${allWaiting} waiting`,
      done > 0 && `${done} done`,
    ]
      .filter(Boolean)
      .join(", ") || `${fleetLive} active`;
  const where = spaceCount > 0 ? ` across ${spaceCount} spaces` : "";
  const fleetNote =
    fleetLive > total || fleetSubagents > 0
      ? `${total} local, ${fleetLive} fleet${fleetSubagents > 0 ? ` incl. ${fleetSubagents} subagents` : ""}`
      : `${total} agents`;
  const title = level === "high" ? "Backpressure" : "High WIP";
  const advice =
    level === "high"
      ? "finish or review existing work before starting new tasks"
      : "consider finishing existing work before starting new tasks";
  return {
    ...base,
    badge: `${title} · ${inFlight} in flight`,
    banner: `${title}: ${inFlight} in flight (${breakdown}) — ${advice}.`,
    detail: `${title}: ${breakdown} (${fleetNote}${where}) — ${advice}`,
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
        const lines = details(
          q,
          (readGw("gateway.exhausted", "brim.exhausted", {}) ?? {})[q.provider],
        );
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
    const bp = backpressureSummary(
      list,
      overrides,
      allSpaces.length,
      shared("agents.fleetGraph"),
    );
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
    const quotas = readGw("gateway.quotas", "brim.quotas", []) ?? [];
    const limits = readGw("gateway.exhausted", "brim.exhausted", {}) ?? {};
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
