export function renderFailedBanner(view, ui, t) {
  return ui
    .h_flex()
    .px(10)
    .py(6)
    .gap(8)
    .items_center()
    .rounded(6)
    .border(1)
    .border_color(t.blocked)
    .child(
      ui
        .div()
        .flex_1()
        .min_w(0)
        .text_size(12)
        .text_color(t.blocked)
        .child(
          `Previous takeover failed${view.failedTakeover.step ? ` (${view.failedTakeover.step})` : ""}: ${view.failedTakeover.error}`,
        ),
    )
    .child(
      ui
        .div()
        .id("dismiss-failed-takeover")
        .size(20)
        .flex_none()
        .rounded(4)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip("Dismiss")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          view.dismissFailedTakeover(cx);
        })
        .child(
          ui.svg("mods/workspace-chrome/x.svg").size(12).text_color(t.dim),
        ),
    );
}

// Bulk Takeover session list & row rendering extracted from bulk-ui.js.
import { providerCounts } from "./bulk.js";

function statusTone(status, t) {
  if (status === "blocked") return t.blocked;
  if (status === "done") return t.done;
  return status === "working" ? t.working : t.dim;
}

function renderFilterChip(ui, t, { id, label, active, dotColor, onClick }) {
  return ui
    .h_flex()
    .id(id)
    .flex_none()
    .h(22)
    .px(7)
    .gap(5)
    .items_center()
    .rounded(5)
    .border(1)
    .border_color(active ? t.accent : t.border)
    .when(active, (el) => el.bg(t.selected))
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => onClick(cx))
    .when(Boolean(dotColor), (el) =>
      el.child(ui.div().size(6).flex_none().rounded(3).bg(dotColor)),
    )
    .child(
      ui
        .div()
        .text_size(11)
        .text_color(active ? t.foreground : t.muted)
        .child(label),
    );
}

function renderSessionCheckbox(
  ui,
  t,
  { effectiveChecked, checked, alreadyOnTarget },
) {
  const borderColor = effectiveChecked
    ? t.accent
    : alreadyOnTarget
      ? t.border
      : t.muted;
  return ui
    .div()
    .size(15)
    .flex_none()
    .rounded(4)
    .border(1)
    .border_color(borderColor)
    .when(effectiveChecked, (el) => el.bg(t.accent))
    .flex()
    .items_center()
    .justify_center()
    .when(effectiveChecked, (el) =>
      el.child(
        ui
          .svg("mods/workspace-chrome/check.svg")
          .size(11)
          .text_color(t.accent_foreground),
      ),
    )
    .when(!effectiveChecked && checked && alreadyOnTarget, (el) =>
      el.child(ui.div().text_size(10).text_color(t.dim).child("\u{2013}")),
    );
}

function renderSessionRow(
  view,
  ctx,
  t,
  { session: s, targetProvider, targetLabel, hasMultipleMachines },
) {
  const { ui, providerIcon } = ctx;
  const checked = view.selected.has(s.terminal);
  const alreadyOnTarget = Boolean(
    targetProvider && s.sourceProvider === targetProvider,
  );
  const effectiveChecked = checked && !alreadyOnTarget;
  const machineLabel = hasMultipleMachines
    ? view.machineTitleOf(s.machine)
    : null;
  const subtitle = [
    s.spaceName && s.spaceName !== s.sessionTitle ? s.spaceName : null,
    machineLabel,
  ]
    .filter(Boolean)
    .join(" \u{B7} ");

  return ui
    .h_flex()
    .id(`bulk-session-${s.terminal}`)
    .flex_none()
    .h(34)
    .px(10)
    .gap(8)
    .items_center()
    .rounded(7)
    .cursor_pointer()
    .when(effectiveChecked, (el) => el.bg(t.raised))
    .hover((row) => row.bg(t.hover))
    .on_click((_e, cx) => view.toggleBulkSession(s.terminal, cx))
    .child(
      renderSessionCheckbox(ui, t, {
        effectiveChecked,
        checked,
        alreadyOnTarget,
      }),
    )
    .child(
      providerIcon(
        s.sourceProvider,
        s.sourceDisplayName,
        t,
        alreadyOnTarget || !checked,
        14,
      ),
    )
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
            .truncate()
            .text_color(alreadyOnTarget || !checked ? t.muted : t.foreground)
            .when(effectiveChecked, (el) => el.font_medium())
            .child(s.sessionTitle),
        )
        .when(Boolean(subtitle), (el) =>
          el.child(
            ui
              .div()
              .flex_none()
              .max_w(160)
              .truncate()
              .text_size(11)
              .text_color(t.dim)
              .child(subtitle),
          ),
        ),
    )
    .child(ui.div().size(6).flex_none().rounded(3).bg(statusTone(s.status, t)))
    .when(alreadyOnTarget, (el) =>
      el.child(
        ui
          .div()
          .flex_none()
          .px(6)
          .py(1)
          .rounded(4)
          .border(1)
          .border_color(t.border)
          .text_size(10.5)
          .text_color(t.dim)
          .child(`already on ${targetLabel}`),
      ),
    )
    .when(!alreadyOnTarget && s.limited, (el) =>
      el.child(
        ui
          .div()
          .flex_none()
          .px(6)
          .py(1)
          .rounded(4)
          .border(1)
          .border_color(t.blocked)
          .text_size(10.5)
          .text_color(t.blocked)
          .child("exhausted"),
      ),
    );
}

export function renderBulkSessions(
  view,
  ctx,
  t,
  { targetProvider, targetLabel },
) {
  const { ui, Scrollbar } = ctx;
  const counts = providerCounts(view.bulkSessions);
  const hasMultipleMachines =
    new Set(view.bulkSessions.map((s) => s.machine ?? null)).size > 1;
  const toolbar = ui
    .h_flex()
    .flex_none()
    .gap(6)
    .items_center()
    .child(
      ui
        .div()
        .flex_none()
        .text_size(11)
        .font_semibold()
        .text_color(t.dim)
        .child("Sessions"),
    )
    .child(
      renderFilterChip(ui, t, {
        id: "bulk-sel-all",
        label: "All",
        active: view.selected.size === view.bulkSessions.length,
        dotColor: null,
        onClick: (cx) => view.selectBulkAll(cx),
      }),
    )
    .child(
      renderFilterChip(ui, t, {
        id: "bulk-sel-none",
        label: "None",
        active: view.selected.size === 0,
        dotColor: null,
        onClick: (cx) => view.selectBulkNone(cx),
      }),
    )
    .children(
      counts.map((c) => {
        const matching = view.bulkSessions.filter(
          (s) => s.sourceProvider === c.provider,
        );
        const onlyThis =
          matching.length > 0 &&
          view.selected.size === matching.length &&
          matching.every((s) => view.selected.has(s.terminal));
        return renderFilterChip(ui, t, {
          id: `bulk-sel-prov-${c.provider ?? "unknown"}`,
          label: `${c.displayName} (${c.count})`,
          active: onlyThis,
          dotColor: c.limited ? t.blocked : null,
          onClick: (cx) => view.selectBulkProvider(c.provider, cx),
        });
      }),
    );

  const rows = view.bulkSessions.map((session) =>
    renderSessionRow(view, ctx, t, {
      session,
      targetProvider,
      targetLabel,
      hasMultipleMachines,
    }),
  );

  return ui
    .v_flex()
    .flex_1()
    .min_h(0)
    .gap(6)
    .child(toolbar)
    .child(
      ui
        .div()
        .relative()
        .flex_1()
        .min_h(0)
        .child(
          ui
            .v_flex()
            .id("bulk-session-list")
            .size_full()
            .gap(2)
            .overflow_y_scroll()
            .children(rows),
        )
        .child(Scrollbar.vertical("bulk-session-list").absolute().inset_0()),
    );
}
