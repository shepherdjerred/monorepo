// Bulk Takeover dialog rendering & state helpers extracted from my-takeover/main.js.
import {
  buildBulkRequests,
  collectBulkSessions,
  eligibleForTarget,
} from "./bulk.js";
import { renderBulkSessions } from "./bulk-sessions.js";

export const STAGGER_OPTIONS = [0, 3000, 5000, 10_000];
export const STAGGER_KEY = "bulk:staggerMs";

export function initBulkState(
  view,
  { shared, spaces, panes, terminals, agents, stored },
) {
  if (view.bulkMode) {
    const exhausted =
      shared?.("gateway.exhausted") ?? shared?.("brim.exhausted") ?? {};
    view.bulkSessions = collectBulkSessions({
      spaces: spaces(),
      panes: panes(),
      terminals: terminals(),
      agents: agents(),
      exhausted,
    });
  } else {
    view.bulkSessions = [];
  }
  view.selected = new Set(view.bulkSessions.map((s) => s.terminal));
  const saved = stored(STAGGER_KEY);
  view.bulkStaggerMs = STAGGER_OPTIONS.includes(saved) ? saved : 3000;
  view.bulkWaitConfirm = false;
}

export function renderEmptyState(view, ui, t, { id, title, message }) {
  return ui
    .v_flex()
    .id(id)
    .track_focus(view.handle)
    .on_key_down((e, cx) => view.key(e, cx))
    .size_full()
    .p(16)
    .gap(10)
    .bg(t.popover)
    .text_size(13)
    .child(
      ui
        .h_flex()
        .gap(8)
        .items_center()
        .child(
          ui
            .svg("mods/my-takeover/takeover.svg")
            .size(16)
            .flex_none()
            .text_color(t.muted),
        )
        .child(ui.div().font_semibold().text_color(t.foreground).child(title)),
    )
    .child(ui.div().text_color(t.muted).child(message))
    .child(ui.div().flex_1())
    .child(
      ui
        .h_flex()
        .justify_end()
        .text_size(11)
        .text_color(t.dim)
        .child("esc close"),
    );
}

export function toggleBulkSession(view, terminal, cx) {
  if (view.selected.has(terminal)) view.selected.delete(terminal);
  else view.selected.add(terminal);
  view.error = "";
  cx.notify();
}

export function selectBulkAll(view, stored, cx) {
  view.selected = new Set(view.bulkSessions.map((s) => s.terminal));
  const saved = stored(STAGGER_KEY);
  view.bulkStaggerMs = STAGGER_OPTIONS.includes(saved) ? saved : 3000;
  view.bulkWaitConfirm = false;
  view.error = "";
  cx.notify();
}

export function selectBulkNone(view, cx) {
  view.selected = new Set();
  view.error = "";
  cx.notify();
}

export function selectBulkProvider(view, provider, stored, cx) {
  const matching = view.bulkSessions
    .filter((s) => s.sourceProvider === provider)
    .map((s) => s.terminal);
  const onlyThis =
    matching.length > 0 &&
    view.selected.size === matching.length &&
    matching.every((id) => view.selected.has(id));
  if (onlyThis) {
    selectBulkAll(view, stored, cx);
  } else {
    view.selected = new Set(matching);
    view.error = "";
    cx.notify();
  }
}

export function startBulkTakeover(view, deps) {
  const { agentArgs, spawnTakeoverWorker, notify, isWin, fallbackHome } = deps;
  if (!view.agents) return "Still finding available agents.";
  const picked = view.pickedEntry();
  const provider = view.provider();
  if (!provider || !picked) return "No replacement agent available.";
  const eligible = eligibleForTarget(
    view.bulkSessions,
    view.selected,
    provider,
  );
  if (eligible.length === 0) {
    return `Select at least one session not already on ${picked.displayName}.`;
  }
  let parsed;
  try {
    parsed = agentArgs(provider, view.choiceFor(provider));
  } catch (error) {
    return error.message;
  }
  const { args, safe, env } = parsed;
  const trimmedNote = view.text.trim();
  const payload = buildBulkRequests({
    sessions: eligible,
    targetProvider: provider,
    agentArgs: args,
    safe,
    agentEnv: env,
    note: trimmedNote === "" ? null : trimmedNote,
    staggerMs: view.bulkStaggerMs,
    waitForConfirmation: view.bulkWaitConfirm,
    windowsLocal: isWin,
    fallbackHome,
  });
  spawnTakeoverWorker(payload);
  const staggerNote =
    view.bulkStaggerMs > 0 && eligible.length > 1
      ? ` (${Math.round(view.bulkStaggerMs / 1000)}s stagger)`
      : "";
  notify({
    title: "Bulk takeover started",
    body: `Transferring ${eligible.length} session${eligible.length === 1 ? "" : "s"} to ${picked.displayName}${staggerNote}…`,
    level: "info",
  });
  return "";
}

export function renderBulkChoiceChips(view, { ui, t, store }) {
  const waitOn = view.bulkWaitConfirm;
  const staggerLabel =
    view.bulkStaggerMs === 0
      ? "Off"
      : `${Math.round(view.bulkStaggerMs / 1000)}s`;
  return [
    ui
      .h_flex()
      .id("bulk-wait-confirm")
      .flex_none()
      .h(24)
      .px(8)
      .gap(4)
      .items_center()
      .rounded(6)
      .border(1)
      .border_color(waitOn ? t.accent : t.border)
      .when(waitOn, (el) => el.bg(t.accent))
      .when(!waitOn, (el) => el.hover((s) => s.bg(t.hover)))
      .cursor_pointer()
      .tooltip(
        "Have transferred agents summarize state and wait for your confirmation before editing",
      )
      .on_click((_e, cx) => {
        view.bulkWaitConfirm = !view.bulkWaitConfirm;
        cx.notify();
      })
      .child(
        ui
          .div()
          .text_size(12)
          .font_medium()
          .text_color(waitOn ? t.accent_foreground : t.foreground)
          .child("Wait"),
      ),
    ui
      .h_flex()
      .id("bulk-stagger")
      .flex_none()
      .h(24)
      .px(8)
      .gap(4)
      .items_center()
      .rounded(6)
      .border(1)
      .border_color(t.border)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(
        "Delay between launching each session (click to cycle: Off, 3s, 5s, 10s)",
      )
      .on_click((_e, cx) => {
        const idx = STAGGER_OPTIONS.indexOf(view.bulkStaggerMs);
        view.bulkStaggerMs =
          STAGGER_OPTIONS[(idx + 1) % STAGGER_OPTIONS.length];
        store(STAGGER_KEY, view.bulkStaggerMs);
        cx.notify();
      })
      .child(ui.div().text_size(11).text_color(t.dim).child("Stagger"))
      .child(
        ui
          .div()
          .text_size(12)
          .text_color(view.bulkStaggerMs > 0 ? t.foreground : t.muted)
          .child(staggerLabel),
      ),
  ];
}

function renderBulkEmpty(view, ui, t) {
  return renderEmptyState(view, ui, t, {
    id: "takeover-bulk",
    title: "Bulk take over",
    message: "No live agent sessions found across your spaces.",
  });
}

function renderBulkProviders(view, ctx, t) {
  const {
    ui,
    shared,
    suggestAgent,
    agentUsage,
    providerIcon,
    suggestedTag,
    usageCells,
  } = ctx;
  const a = view.agents;
  if (!a) {
    return ui
      .div()
      .flex_none()
      .px(10)
      .py(6)
      .text_color(t.dim)
      .child("Finding agents…");
  }
  const now = Date.now();
  const cards = shared("gateway.quotas") ?? shared("brim.quotas");
  const suggested = suggestAgent(a.choices, cards, now);
  const rows = a.choices.map((e, i) => {
    const on = i === view.pick;
    const usage = agentUsage(e.provider, cards, now);
    return ui
      .h_flex()
      .id(`bulk-agent-${e.provider}`)
      .flex_none()
      .h(30)
      .px(10)
      .gap(10)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        view.pick = i;
        view.userPickedProvider = true;
        view.manualProvider = e.provider;
        view.error = "";
        view.loadCatalog(view.provider(), cx);
        cx.notify();
      })
      .child(providerIcon(e.provider, e.displayName, t, false))
      .child(
        ui
          .h_flex()
          .flex_1()
          .min_w(0)
          .gap(6)
          .items_center()
          .child(
            ui
              .div()
              .flex_none()
              .text_color(t.foreground)
              .when(on, (el) => el.font_semibold())
              .child(e.displayName),
          )
          .when(suggested?.provider === e.provider, (el) =>
            el.child(suggestedTag(ui, t, suggested)),
          ),
      )
      .when(Boolean(usage), (el) => el.child(usageCells(ui, t, usage, on)));
  });
  if (rows.length === 0) {
    rows.push(
      ui
        .div()
        .flex_none()
        .px(10)
        .py(6)
        .text_color(t.dim)
        .child(a.error ? `Agents: ${a.error}` : "No agents available."),
    );
  }
  return ui
    .v_flex()
    .flex_none()
    .max_h(152)
    .id("bulk-provider-list")
    .overflow_y_scroll()
    .children(rows);
}

function renderBulkFooter(view, ui, t, { hint, canTransfer, eligibleCount }) {
  return ui
    .h_flex()
    .flex_none()
    .gap(8)
    .items_center()
    .child(
      ui
        .div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(11)
        .text_color(t.dim)
        .child(hint),
    )
    .child(
      ui
        .h_flex()
        .id("bulk-cancel")
        .flex_none()
        .h(28)
        .px(10)
        .items_center()
        .rounded(6)
        .border(1)
        .border_color(t.border)
        .text_size(12)
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => view.close())
        .child("Cancel"),
    )
    .child(
      ui
        .h_flex()
        .id("bulk-submit")
        .flex_none()
        .h(28)
        .px(12)
        .items_center()
        .rounded(6)
        .when(canTransfer, (el) =>
          el
            .bg(t.accent)
            .text_color(t.accent_foreground)
            .font_medium()
            .cursor_pointer()
            .on_click((_e, cx) => view.goBulk(cx)),
        )
        .when(!canTransfer, (el) => el.bg(t.raised).text_color(t.dim))
        .text_size(12)
        .child(
          eligibleCount === 0
            ? "Transfer"
            : `Transfer ${eligibleCount} session${eligibleCount === 1 ? "" : "s"}`,
        ),
    );
}

export function renderBulkDialog(view, ctx, t) {
  const { ui, Textarea, offersPlan, isWin } = ctx;
  if (view.bulkSessions.length === 0) return renderBulkEmpty(view, ui, t);
  const picked = view.pickedEntry();
  const targetProvider = view.provider();
  const targetLabel = picked?.displayName ?? "…";
  const eligible = eligibleForTarget(
    view.bulkSessions,
    view.selected,
    targetProvider,
  );
  const planHint = offersPlan(targetProvider)
    ? `${isWin ? "Alt+P" : "\u{2325}P"} plan \u{B7} `
    : "";
  const capsHint = isWin
    ? "Alt+M/O/E mode, model, effort"
    : "\u{2325}M \u{2325}O \u{2325}E";
  const canTransfer = eligible.length > 0 && Boolean(targetProvider);
  const hint = view.choosing
    ? "↑↓ choose · ↵ pick · esc back"
    : `↑↓ target · ${planHint}${capsHint} · ↵ transfer · esc cancel`;
  return ui
    .v_flex()
    .id("takeover-bulk")
    .track_focus(view.handle)
    .on_key_down((e, cx) => view.key(e, cx))
    .size_full()
    .p(16)
    .gap(10)
    .bg(t.popover)
    .text_size(13)
    .child(
      ui
        .h_flex()
        .gap(8)
        .items_center()
        .child(
          ui
            .svg("mods/my-takeover/takeover.svg")
            .size(15)
            .flex_none()
            .text_color(t.accent),
        )
        .child(
          ui
            .div()
            .flex_1()
            .font_semibold()
            .text_color(t.foreground)
            .child("Bulk take over"),
        )
        .child(
          ui
            .div()
            .text_size(11)
            .text_color(canTransfer ? t.accent : t.dim)
            .child(
              `${eligible.length} of ${view.bulkSessions.length} to transfer \u{B7} same machine`,
            ),
        ),
    )
    .child(
      ui
        .v_flex()
        .flex_none()
        .gap(4)
        .child(
          ui
            .div()
            .text_size(11)
            .font_semibold()
            .text_color(t.dim)
            .child("Target agent"),
        )
        .child(renderBulkProviders(view, ctx, t)),
    )
    .child(view.renderChoices(t))
    .when(Boolean(view.choosing), (el) => el.child(view.renderOptions(t)))
    .when(!view.choosing, (el) =>
      el.child(
        renderBulkSessions(view, ctx, t, { targetProvider, targetLabel }),
      ),
    )
    .child(
      Textarea.new(view.input)
        .px(10)
        .py(6)
        .rounded(6)
        .border(1)
        .border_color(view.inputFocused ? t.accent : t.input)
        .bg(t.background)
        .text_color(t.foreground),
    )
    .when(Boolean(view.error), (el) =>
      el.child(ui.div().text_size(12).text_color(t.blocked).child(view.error)),
    )
    .child(
      renderBulkFooter(view, ui, t, {
        hint,
        canTransfer,
        eligibleCount: eligible.length,
      }),
    );
}
