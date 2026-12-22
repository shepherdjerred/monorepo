// Right-panel Connected Agent Graph inspector mod (`my-graph`).
// Polls `toolkit agent inspect <focusedHcAddress> --json` every 5s only while
// visible & active in `panel-body`, with an instant preview from `agents.fleetGraph`.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  checking,
  exec,
  focused,
  layout,
  panes,
  run,
  shared,
  terminals,
  theme,
  window,
} from "herdr";
import {
  externalOpenCommand,
  graphPanelShown,
  parseAgentInspect,
  previewFromFleetGraph,
} from "./graph.js";
import {
  renderConnectedWork,
  renderHeader,
  renderRuntimeCard,
  renderUsageCard,
} from "./cards.js";

const shown = () => Boolean(window()?.visible && graphPanelShown(layout()));

async function runExternalOpen(spec) {
  try {
    await exec(spec.command, spec.args);
  } catch {
    // Ignore external URL opener failures.
  }
}

function openUrl(url) {
  const spec = externalOpenCommand(url, window()?.platform);
  if (!spec) return;
  void runExternalOpen(spec);
}

function focusedTargetAddress() {
  const f = focused();
  if (f?.agent) return f.agent;
  if (f?.terminal) return f.terminal;
  const activeAgent = agents().find((a) => a.focused);
  if (activeAgent?.address) return activeAgent.address;
  const activePane = panes().find((p) => p.focused && p.terminal);
  return activePane?.terminal ?? null;
}

function lookupFleet(address) {
  const map = shared("agents.fleetGraph")?.byTerminal;
  if (!map || !address) return null;
  if (address.includes("/")) {
    return map[address] ?? map[address.toLowerCase()] ?? null;
  }
  const host = String(shared("herdr.local-host") ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");
  if (host && map[`${host}/${address}`]) return map[`${host}/${address}`];
  const bare = map[address];
  if (!bare) return null;
  const bareHost = String(
    bare.herdrCoreId ?? bare.machineId ?? bare.hostname ?? "",
  )
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");
  return !host || !bareHost || bareHost === host ? bare : null;
}

export default class Graph extends View {
  init() {
    this.target = null;
    this.inspected = null;
    this.inspectedFor = null;
    this.loading = false;
    this.timer = null;
    this.polling = false;
  }

  schedule(cx, target) {
    if (checking()) return;
    if (!target || !shown()) {
      this.timer?.cancel();
      this.timer = null;
      return;
    }
    if (target !== this.target) {
      this.target = target;
      this.inspected = null;
      this.inspectedFor = null;
      this.timer?.cancel();
      this.timer = cx.timer.after(0, (timerCx) => {
        this.poll(timerCx);
      });
      return;
    }
    this.timer ??= cx.timer.after(0, (timerCx) => {
      this.poll(timerCx);
    });
  }

  poll(cx) {
    this.timer = null;
    const target = this.target;
    if (!target || !shown()) return;
    this.timer = cx.timer.after(5000, (timerCx) => {
      this.poll(timerCx);
    });
    if (this.polling) return;
    this.polling = true;
    this.loading = this.inspectedFor !== target;
    cx.spawn(async (taskCx) => {
      try {
        const r = await exec(
          "toolkit",
          ["agent", "inspect", target, "--json"],
          { timeout: 4500 },
        );
        if (!shown() || this.target !== target) return;
        const parsed = r.code === 0 ? parseAgentInspect(r.stdout) : null;
        if (parsed) {
          this.inspected = parsed;
          this.inspectedFor = target;
        }
        this.loading = false;
        taskCx.notify();
      } catch {
        this.loading = false;
        taskCx.notify();
      } finally {
        this.polling = false;
      }
    });
  }

  focusOrOpenChild(child, liveTerms, paneByTerm) {
    if (child.hcAddress && liveTerms.has(child.hcAddress)) {
      if (paneByTerm.has(child.hcAddress)) {
        run("pane.focus", { terminal: child.hcAddress });
      } else {
        run("terminal.peek", { terminal: child.hcAddress });
      }
      return;
    }
    if (child.hubUrl) openUrl(child.hubUrl);
  }

  render(cx) {
    const t = theme();
    const target = focusedTargetAddress();
    this.schedule(cx, target);
    const liveTerms = new Set(
      terminals()
        .filter((k) => k.state === "live")
        .map((k) => k.address),
    );
    const paneByTerm = new Map(
      panes()
        .filter((p) => p.terminal)
        .map((p) => [p.terminal, p]),
    );
    const term = terminals().find((k) => k.address === target) ?? null;
    const agent = agents().find((a) => a.address === target) ?? null;
    const data =
      (this.inspectedFor === target ? this.inspected : null) ??
      previewFromFleetGraph(lookupFleet(target), term, agent);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .rounded(8)
      .text_size(13)
      .text_color(t.foreground)
      .when(Boolean(data), (el) => el.child(renderHeader(t, data, openUrl)))
      .when(!data, (el) =>
        el.child(
          h_flex()
            .px(12)
            .py(10)
            .gap(6)
            .items_center()
            .child(svg("mods/my-graph/graph.svg").size(14).text_color(t.muted))
            .child(div().font_semibold().child("Graph")),
        ),
      )
      .child(
        v_flex()
          .id("graph-body")
          .flex_1()
          .min_h(0)
          .p(8)
          .gap(8)
          .overflow_y_scrollbar()
          .when(!target, (el) =>
            el.child(
              div()
                .px(4)
                .text_color(t.muted)
                .child("Focus an agent pane to inspect its connected graph."),
            ),
          )
          .when(Boolean(target && !data), (el) =>
            el.child(
              div()
                .px(4)
                .text_color(t.muted)
                .child(
                  this.loading
                    ? `Loading graph for ${target}…`
                    : `No registry record found for ${target}.`,
                ),
            ),
          )
          .when(Boolean(data), (el) =>
            el
              .child(
                renderRuntimeCard(t, data, liveTerms, {
                  onSelectChild: (child) => {
                    this.focusOrOpenChild(child, liveTerms, paneByTerm);
                  },
                  openUrl,
                }),
              )
              .child(renderUsageCard(t, data.usage, openUrl))
              .child(renderConnectedWork(t, data.linkGroups, openUrl)),
          ),
      );
  }
}
