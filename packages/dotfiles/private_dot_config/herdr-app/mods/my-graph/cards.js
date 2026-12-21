// GPUI card renderers for the my-graph right-panel inspector.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { formatTokens, hubAgentUrl, normalizeStatusTone } from "./graph.js";

function shortPath(p) {
  if (!p) return null;
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : p;
}

function sectionCard(t, heading, actionEl, body) {
  return v_flex()
    .flex_none()
    .rounded(8)
    .border(1)
    .border_color(t.border)
    .bg(t.raised)
    .p(10)
    .gap(6)
    .child(
      h_flex()
        .items_center()
        .justify_between()
        .gap(8)
        .child(
          div()
            .text_size(11.5)
            .font_semibold()
            .text_color(t.muted)
            .child(heading),
        )
        .when(Boolean(actionEl), (el) => el.child(actionEl)),
    )
    .child(body);
}

function kvRow(t, label, value, tone) {
  return h_flex()
    .gap(10)
    .items_center()
    .text_size(12)
    .child(div().flex_none().text_color(t.muted).child(label))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_right()
        .text_color(tone ? (t[tone] ?? t.foreground) : t.foreground)
        .child(value),
    );
}

function pillButton(t, id, label, onClick) {
  return h_flex()
    .id(id)
    .px(8)
    .py(3)
    .rounded(6)
    .border(1)
    .border_color(t.border)
    .bg(t.chrome)
    .text_size(11.5)
    .text_color(t.foreground)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).border_color(t.accent))
    .on_click(onClick)
    .child(label);
}

export function renderHeader(t, data, openUrl) {
  const tone = normalizeStatusTone(data.status);
  const subtitle = [data.harness, data.harnessVersion]
    .filter(Boolean)
    .join(" ");
  return h_flex()
    .flex_none()
    .px(12)
    .py(10)
    .gap(8)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .child(
      div()
        .size(8)
        .flex_none()
        .rounded(4)
        .bg(t[tone] ?? t.dim),
    )
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(1)
        .child(
          div()
            .truncate()
            .font_semibold()
            .text_size(13)
            .text_color(t.foreground)
            .child(data.name),
        )
        .when(Boolean(subtitle), (el) =>
          el.child(
            div().truncate().text_size(11).text_color(t.muted).child(subtitle),
          ),
        ),
    )
    .when(Boolean(data.hubUrl), (el) =>
      el.child(
        pillButton(t, "graph-open-hub", "Open in Hub", () =>
          openUrl(data.hubUrl),
        ),
      ),
    );
}

export function renderRuntimeCard(t, data, liveTerms, actions) {
  const { onSelectChild, openUrl } = actions;
  const rt = data.runtime;
  const modelVal = rt.model
    ? rt.modelSource === "launch"
      ? `${rt.model} (at launch)`
      : rt.model
    : "Unknown";
  const parentUrl = rt.parentKey ? hubAgentUrl(rt.parentKey) : null;
  const body = v_flex()
    .gap(4)
    .child(kvRow(t, "Model", modelVal))
    .when(Boolean(rt.effort), (el) => el.child(kvRow(t, "Effort", rt.effort)))
    .when(Boolean(rt.machine), (el) =>
      el.child(kvRow(t, "Machine", rt.machine)),
    )
    .when(Boolean(rt.branch ?? rt.worktreePath), (el) =>
      el.child(
        h_flex()
          .gap(8)
          .items_center()
          .text_size(12)
          .child(div().flex_none().text_color(t.muted).child("Worktree"))
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .justify_end()
              .items_center()
              .gap(5)
              .child(
                div()
                  .min_w(0)
                  .truncate()
                  .text_color(t.foreground)
                  .child(rt.branch ?? shortPath(rt.worktreePath)),
              )
              .when(rt.dirty, (rowEl) =>
                rowEl.child(
                  div()
                    .flex_none()
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .bg(`${t.working}26`)
                    .text_size(10)
                    .font_semibold()
                    .text_color(t.working)
                    .child("dirty"),
                ),
              ),
          ),
      ),
    )
    .when(Boolean(rt.worktreePath && rt.branch), (el) =>
      el.child(
        div()
          .truncate()
          .text_size(11)
          .text_color(t.dim)
          .child(shortPath(rt.worktreePath)),
      ),
    )
    .when(Boolean(rt.parentKey), (el) =>
      el.child(
        h_flex()
          .id("graph-parent")
          .pt(3)
          .gap(6)
          .items_center()
          .text_size(11.5)
          .cursor_pointer()
          .hover((s) => s.text_color(t.accent))
          .on_click(() => parentUrl && openUrl(parentUrl))
          .child(div().flex_none().text_color(t.muted).child("Parent"))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_right()
              .text_color(t.accent)
              .child(rt.parentKey),
          ),
      ),
    )
    .when(data.children.length > 0, (el) =>
      el.child(
        v_flex()
          .pt(4)
          .gap(3)
          .border_t(1)
          .border_color(t.border)
          .child(
            div()
              .text_size(11)
              .text_color(t.muted)
              .child(`Subagents (${data.children.length})`),
          )
          .children(
            data.children.map((child) => {
              const cTone = normalizeStatusTone(child.status);
              const isLocal = Boolean(
                child.hcAddress && liveTerms.has(child.hcAddress),
              );
              return h_flex()
                .id(`graph-child-${child.key}`)
                .px(6)
                .py(4)
                .gap(6)
                .rounded(6)
                .items_center()
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .tooltip(
                  isLocal
                    ? `Focus ${child.hcAddress}`
                    : `Open ${child.key} in Hub`,
                )
                .on_click(() => onSelectChild(child))
                .child(
                  div()
                    .size(6)
                    .flex_none()
                    .rounded(3)
                    .bg(t[cTone] ?? t.dim),
                )
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(12)
                    .text_color(t.foreground)
                    .child(child.name),
                )
                .when(Boolean(child.model), (childEl) =>
                  childEl.child(
                    div()
                      .flex_none()
                      .max_w(90)
                      .truncate()
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child(child.model),
                  ),
                );
            }),
          ),
      ),
    );
  return sectionCard(t, "Runtime & Worktree", null, body);
}

export function renderUsageCard(t, usage, openUrl) {
  const bar = usage.contextBar;
  const body = v_flex()
    .gap(6)
    .when(Boolean(bar), (el) =>
      el.child(
        v_flex()
          .gap(3)
          .child(kvRow(t, "Context", bar.label, bar.tone))
          .child(
            div()
              .w_full()
              .h(6)
              .rounded(3)
              .bg(t.chrome)
              .child(
                div()
                  .h_full()
                  .w(`${bar.percent}%`)
                  .rounded(3)
                  .bg(t[bar.tone] ?? t.accent),
              ),
          ),
      ),
    )
    .child(kvRow(t, "Turns", String(usage.turns ?? 0)))
    .child(
      kvRow(
        t,
        "Tokens (in / cache)",
        `${formatTokens(usage.inputTokens)} / ${formatTokens(usage.cachedTokens)}`,
      ),
    )
    .child(
      kvRow(
        t,
        "Tokens (out / reason)",
        `${formatTokens(usage.outputTokens)} / ${formatTokens(usage.reasoningTokens)}`,
      ),
    )
    .child(kvRow(t, "Cost", usage.costLabel ?? "Unavailable"));
  return sectionCard(
    t,
    "LLM Usage",
    pillButton(t, "graph-traces", "View Traces", () =>
      openUrl(usage.tracesUrl),
    ),
    body,
  );
}

export function renderConnectedWork(t, linkGroups, openUrl) {
  const body = v_flex()
    .gap(8)
    .when(linkGroups.length === 0, (el) =>
      el.child(
        div()
          .text_size(12)
          .text_color(t.dim)
          .child("No linked PRs, issues, incidents, or plans yet."),
      ),
    )
    .children(
      linkGroups.map((group) =>
        v_flex()
          .gap(4)
          .child(
            div()
              .text_size(11)
              .font_medium()
              .text_color(t.dim)
              .child(group.label),
          )
          .children(
            group.items.map((item) =>
              v_flex()
                .id(`graph-link-${item.id}`)
                .px(8)
                .py(6)
                .gap(3)
                .rounded(6)
                .border(1)
                .border_color(t.border)
                .bg(t.chrome)
                .when(Boolean(item.url), (el) =>
                  el
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).border_color(t.accent))
                    .on_click(() => openUrl(item.url)),
                )
                .child(
                  h_flex()
                    .gap(6)
                    .items_center()
                    .child(
                      div()
                        .flex_none()
                        .font_semibold()
                        .text_size(12)
                        .text_color(item.url ? t.accent : t.foreground)
                        .child(item.refId),
                    )
                    .when(Boolean(item.status), (el) =>
                      el.child(
                        div()
                          .flex_none()
                          .px(5)
                          .py(1)
                          .rounded(4)
                          .bg(t.raised)
                          .text_size(10)
                          .text_color(t.muted)
                          .child(item.status),
                      ),
                    ),
                )
                .when(Boolean(item.title), (el) =>
                  el.child(
                    div()
                      .truncate()
                      .text_size(11.5)
                      .text_color(t.muted)
                      .child(item.title),
                  ),
                )
                .when(item.deliveries.length > 0, (el) =>
                  el.child(
                    h_flex()
                      .gap(4)
                      .pt(2)
                      .children(
                        item.deliveries.map((d) =>
                          div()
                            .px(5)
                            .py(1)
                            .rounded(4)
                            .bg(t.raised)
                            .text_size(10)
                            .text_color(t.done)
                            .child(`Delivery: ${d.status ?? d.refId}`),
                        ),
                      ),
                  ),
                ),
            ),
          ),
      ),
    );
  return sectionCard(t, "Connected Work", null, body);
}
