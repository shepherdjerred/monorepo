import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  checking,
  exec,
  layout,
  shared,
  terminals,
  theme,
  window,
} from "herdr";
import {
  accountUsage,
  parseUsageBatch,
  usageAgentName,
  usageFingerprint,
  usagePanelShown,
  usagePresentation,
  usageRows,
  usageTargetsByMachine,
} from "./usage.js";

const shown = () => window()?.visible && usagePanelShown(layout());

function detailsCard(t, details, usage, now) {
  const { account, limits } = accountUsage(
    usage,
    shared("gateway.quotas") ?? shared("brim.quotas") ?? [],
    now,
  );
  return v_flex()
    .px(10)
    .py(8)
    .gap(4)
    .text_size(12)
    .text_color(t.foreground)
    .border_t(1)
    .border_color(t.border)
    .children(
      details.map(([label, value]) =>
        h_flex()
          .gap(10)
          .child(div().flex_none().text_color(t.muted).child(label))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .text_right()
              .child(value ?? "Unavailable"),
          ),
      ),
    )
    .child(div().pt(5).font_semibold().child("Shared account limits"))
    .when(Boolean(account), (el) =>
      el.child(div().text_color(t.muted).child(account)),
    )
    .when(!limits.length, (el) =>
      el.child(div().text_color(t.muted).child("Unavailable")),
    )
    .children(
      limits.map((limit) => {
        const used =
          limit.usedPercent === undefined
            ? "Usage unavailable"
            : `${Math.round(limit.usedPercent)}% used`;
        return v_flex()
          .gap(1)
          .child(div().child(`${limit.label} · ${used}`))
          .when(limit.resetsAt !== undefined, (el) =>
            el.child(
              div()
                .text_color(t.muted)
                .child(`Resets ${new Date(limit.resetsAt).toLocaleString()}`),
            ),
          );
      }),
    );
}

export default class Usage extends View {
  init() {
    this.live = new Map();
    this.cache = new Map();
    this.timer = null;
    this.polling = false;
    this.expanded = null;
  }

  schedule(cx) {
    if (checking()) return;
    if (!shown() || !this.live.size) {
      this.cache.clear();
      this.timer?.cancel();
      this.timer = null;
    } else if (!this.timer) {
      this.timer = cx.timer.after(0, (cx) => this.poll(cx));
    }
  }

  poll(cx) {
    this.timer = null;
    if (!shown() || !this.live.size) {
      this.cache.clear();
      return;
    }
    this.timer = cx.timer.after(5000, (cx) => this.poll(cx));
    if (this.polling) return;
    this.polling = true;
    const targets = this.live;
    cx.spawn(async (cx) => {
      try {
        const batches = await Promise.allSettled(
          [...usageTargetsByMachine(targets)].map(async ([machine, batch]) => {
            const r = await exec(
              "toolkit",
              ["agent", "usage", "--json", ...batch.map(({ id }) => id)],
              {
                on: machine,
                timeout: 4000,
              },
            );
            return r.code === 0
              ? parseUsageBatch(r.stdout, batch, Date.now())
              : [];
          }),
        );
        if (!shown()) return;
        const cache = new Map();
        for (const response of batches) {
          if (response.status !== "fulfilled") continue;
          for (const [address, usage] of response.value) {
            const fingerprint = usageFingerprint(targets.get(address));
            if (
              this.live.has(address) &&
              usageFingerprint(this.live.get(address)) === fingerprint
            )
              cache.set(address, { fingerprint, usage });
          }
        }
        if (JSON.stringify([...cache]) !== JSON.stringify([...this.cache])) {
          this.cache = cache;
          cx.notify();
        }
      } finally {
        this.polling = false;
      }
    });
  }

  card(t, row, reports, now) {
    const { terminal, agent, usage } = row;
    const address = terminal.address;
    const expanded = this.expanded === address;
    const name = usageAgentName(row);
    const space = agent?.space_name ?? reports.get(terminal.parent)?.space_name;
    const machine = address.includes("/")
      ? address.slice(0, address.lastIndexOf("/"))
      : null;
    const where = [space, machine].filter(Boolean).join(" · ");
    const { selection, metrics, details } = usagePresentation(usage);
    const action = expanded ? "Hide usage details" : "Show usage details";
    return v_flex()
      .flex_none()
      .rounded(8)
      .border(1)
      .border_color(t.border)
      .bg(t.raised)
      .child(
        h_flex()
          .id(`usage-${address}`)
          .px(10)
          .py(8)
          .gap(8)
          .items_center()
          .rounded(8)
          .cursor_pointer()
          .hover((style) => style.bg(t.hover))
          .role("button")
          .accessibility_label(
            [name, action, selection, metrics].filter(Boolean).join(" · "),
          )
          .on_click((_e, cx) => {
            this.expanded = expanded ? null : address;
            cx.notify();
          })
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(3)
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .font_semibold()
                      .child(name),
                  )
                  .when(Boolean(where), (el) =>
                    el.child(
                      div()
                        .min_w(0)
                        .truncate()
                        .text_size(11)
                        .text_color(t.muted)
                        .child(where),
                    ),
                  ),
              )
              .child(
                h_flex()
                  .gap(8)
                  .text_size(11.5)
                  .text_color(t.muted)
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .child(selection || metrics || "Usage unavailable"),
                  )
                  .when(Boolean(selection && metrics), (el) =>
                    el.child(div().flex_none().child(metrics)),
                  ),
              ),
          )
          .child(
            svg(
              `mods/workspace-chrome/chevron-${expanded ? "down" : "right"}.svg`,
            )
              .size(11)
              .flex_none()
              .text_color(t.muted),
          ),
      )
      .when(expanded, (el) => el.child(detailsCard(t, details, usage, now)));
  }

  render(cx) {
    const t = theme();
    const now = Date.now();
    this.live = new Map(
      terminals()
        .filter((term) => term.state === "live")
        .map((term) => [term.address, term]),
    );
    this.schedule(cx);
    const reports = new Map(agents().map((agent) => [agent.address, agent]));
    const rows = usageRows(
      this.live,
      reports,
      this.cache,
      shared("agents.fleetGraph"),
      shared("herdr.local-host"),
    );
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .rounded(8)
      .text_size(13)
      .text_color(t.foreground)
      .child(div().px(12).py(10).font_semibold().child("Usage"))
      .child(
        v_flex()
          .id("usage-list")
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(8)
          .gap(6)
          .overflow_y_scrollbar()
          .when(!rows.length, (el) =>
            el.child(
              div().px(4).text_color(t.muted).child("No agents running."),
            ),
          )
          .children(rows.map((row) => this.card(t, row, reports, now))),
      );
  }
}
