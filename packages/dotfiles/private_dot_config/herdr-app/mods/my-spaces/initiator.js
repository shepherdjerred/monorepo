// Space filtering (provider limits, initiator tab) and machine names, icons
// and load for my-spaces.

const PROVIDER = {
  "claude-code": "claude-code",
  claude: "claude-code",
  codex: "codex",
  antigravity: "antigravity",
  agy: "antigravity",
  gemini: "antigravity",
  grok: "grok",
  "grok-build": "grok",
  muse: "muse",
};

const fromArgv = (argv) =>
  argv
    .flatMap((a) => a.split(/[\s'"]+/))
    .map((w) =>
      w
        .split(/[\\/]/)
        .pop()
        .replace(/\.exe$/i, "")
        .toLowerCase(),
    )
    .find((w) => PROVIDER[w]);

/** `pools`: each Antigravity chat's quota pool, from my-agents. */
export function allAtLimit(s, ps, { argvOf, pools }, limits) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  const provider = (p) =>
    PROVIDER[p.app] ??
    PROVIDER[p.program?.key] ??
    PROVIDER[fromArgv(argvOf.get(p.terminal) ?? [])];
  const mine = ps.filter(
    (p) =>
      tabs.has(p.tab) &&
      (Boolean(p.program?.agent) || provider(p) !== undefined),
  );
  const limited = (p) => {
    const id = provider(p);
    if (limits[id]) return true;
    return id === "antigravity" && Boolean(limits[pools?.[p.terminal]]);
  };
  return mine.length > 0 && mine.every((p) => limited(p));
}

export function spaceLiveTerminals(s, ps, termByAddr) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  const seen = new Set();
  const live = [];
  for (const p of ps) {
    if (!p.terminal || !tabs.has(p.tab) || seen.has(p.terminal)) continue;
    seen.add(p.terminal);
    const term = termByAddr.get(p.terminal);
    if (term?.state === "live") live.push(term);
  }
  return live;
}

export function matchesInitiatorTab(s, ps, termByAddr, tab) {
  if (tab !== "human" && tab !== "machine") return true;
  const live = spaceLiveTerminals(s, ps, termByAddr);
  if (tab === "human") {
    if (s.active) return true;
    return !(
      live.length > 0 &&
      live.every((k) => k.labels?.["agent.initiator"] === "machine")
    );
  }
  return live.some((k) => k.labels?.["agent.initiator"] === "machine");
}

// Display names only. hc machine names and addresses stay as they are.
const MACHINE_TITLES = {
  "jerreds-macbook-pro": "MacBook",
  macbook: "MacBook",
  "jerred-desktop": "Windows",
  desktop: "Windows",
  "mac-mini": "Karpathy",
  karpathy: "Karpathy",
  jobs: "Jobs",
  "jerreds-mac-mini": "Jobs",
};
function hostKey(value) {
  if (value == null) return "";
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");
}

export function machineTitle(name, info, localHost, platform) {
  const keys = name == null ? [localHost] : [name, info?.host, info?.target];
  for (const key of keys) {
    const title = MACHINE_TITLES[hostKey(key)];
    if (title) return title;
  }
  if (name == null && platform === "windows") return "Windows";
  return name ?? "This computer";
}

// Same glyphs as the agents list. An unlisted machine keeps the generic server.
const DEVICE_ICONS = {
  karpathy: "mac-mini-top",
  "mac-mini": "mac-mini-top",
  jobs: "mac-mini-top",
  "jerreds-mac-mini": "mac-mini-top",
  desktop: "windows",
  "jerred-desktop": "windows",
  "jerreds-macbook-pro": "laptop",
};

function machineIcon(name, info, platform) {
  if (name == null) return platform === "windows" ? "windows" : "laptop";
  for (const key of [name, info?.target, info?.host]) {
    const icon = DEVICE_ICONS[hostKey(key)];
    if (icon) return icon;
  }
  return null;
}

export function machineIconPath(name, info, platform) {
  const icon = machineIcon(name, info, platform);
  return icon
    ? `mods/my-agents/${icon}.svg`
    : `mods/workspace-chrome/${name ? "server" : "monitor"}.svg`;
}

// How loaded each machine is, from the readings its agent reporter sends about
// every 20 seconds (`toolkit agent queue --json`).

const LOAD_MAX_AGE_MS = 2 * 60_000;

/**
 * Machine title -> { cpu, memory, pressure, loadAvg1m, iowaitPct, diskUsedPct,
 * diskFreeGb, inodeUsedPct, processCount, worker }, only for machines that
 * are online with a reading from the last two minutes. The rest have no data.
 */
export function machineLoads(workers, readAt, now) {
  const loads = {};
  for (const w of Array.isArray(workers) ? workers : []) {
    const title = MACHINE_TITLES[hostKey(w?.id)] ?? w?.label;
    const at =
      w?.vitalsObservedAt == null ? readAt : Date.parse(w.vitalsObservedAt);
    if (!title || !w.online || !(now - at <= LOAD_MAX_AGE_MS)) continue;
    if (w.cpuUtilPct == null || w.memoryUsedPct == null) continue;
    loads[title] = {
      cpu: w.cpuUtilPct,
      memory: w.memoryUsedPct,
      pressure: w.memoryPressure ?? null,
      loadAvg1m: w.loadAvg1m ?? null,
      iowaitPct: w.iowaitPct ?? null,
      diskUsedPct: w.diskUsedPct ?? null,
      diskFreeGb: w.diskFreeGb ?? null,
      inodeUsedPct: w.inodeUsedPct ?? null,
      processCount: w.processCount ?? null,
      worker: w,
    };
  }
  return loads;
}

const percent = (n) => `${Math.round(n)}%`;

function formatProcs(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n));
}

const HEALTH_CHECKS = [
  {
    get: (l) => l.diskUsedPct,
    crit: 95,
    warn: 85,
    fmt: (v) => `Disk ${percent(v)}`,
  },
  {
    get: (l) => (l.diskFreeGb == null ? null : -l.diskFreeGb),
    crit: -15,
    warn: -30,
    fmt: (v) => `Disk ${Math.round(-v)}GB`,
  },
  {
    get: (l) => l.inodeUsedPct,
    crit: 90,
    warn: 80,
    fmt: (v) => `Inodes ${percent(v)}`,
  },
  {
    get: (l) => l.memory,
    crit: 90,
    warn: 75,
    fmt: (v) => `Mem ${percent(v)}`,
    inline: true,
  },
  {
    get: (l) => l.cpu,
    crit: 90,
    warn: 75,
    fmt: (v) => `CPU ${percent(v)}`,
    inline: true,
  },
  {
    get: (l) => l.iowaitPct,
    crit: 40,
    warn: 20,
    fmt: (v) => `IO ${percent(v)}`,
  },
  {
    get: (l) => l.processCount,
    crit: 3500,
    warn: 2000,
    fmt: (v) => `Procs ${formatProcs(v)}`,
  },
];

const PRESSURE_FINDING = {
  critical: { level: "critical", label: "Mem critical", badge: true },
  warn: { level: "warn", label: "Mem tight", badge: true },
};

function collectHealthFindings(load) {
  const items = [];
  const pressure = PRESSURE_FINDING[load.pressure];
  if (pressure) items.push(pressure);
  for (const c of HEALTH_CHECKS) {
    const v = c.get(load);
    if (v == null) continue;
    const level = v >= c.crit ? "critical" : v >= c.warn ? "warn" : null;
    if (level) items.push({ level, label: c.fmt(v), badge: !c.inline });
  }
  const cores = load.worker?.cpuCores;
  if (cores && load.loadAvg1m != null && load.loadAvg1m / cores >= 1.25) {
    items.push({
      level: "warn",
      label: `Load ${(load.loadAvg1m / cores).toFixed(1)}x`,
      badge: true,
    });
  }
  if (load.worker?.saturated && items.length === 0) {
    items.push({ level: "warn", label: "Busy", badge: true });
  }
  return items;
}

/**
 * Overall host health and schedulability verdict:
 * `ok` (room for more tasks), `warn` (tight/busy), or `critical` (avoid scheduling).
 * `badge` omits CPU/Memory percentages since those are already rendered as inline bars.
 */
export function machineHealth(load) {
  if (!load) return { level: "unknown", badge: null, reasons: [] };
  const items = collectHealthFindings(load);
  const critical = items.filter((i) => i.level === "critical");
  const warn = items.filter((i) => i.level === "warn");
  const ordered = [...critical, ...warn];
  if (ordered.length === 0) return { level: "ok", badge: null, reasons: [] };
  const badge = ordered.find((i) => i.badge)?.label ?? null;
  return {
    level: critical.length > 0 ? "critical" : "warn",
    badge,
    reasons: ordered.map((i) => i.label),
  };
}

/**
 * The one of `titles` with the most room: healthy (`ok`), not saturated,
 * no memory pressure, and the lowest of its fuller resource. Null unless two
 * can be compared.
 */
export function leastBusy(titles, loads) {
  const known = [...new Set(titles)].filter((title) => loads[title]);
  if (known.length < 2) return null;
  const full = (title) => Math.max(loads[title].cpu, loads[title].memory);
  const open = known.filter(
    (title) =>
      !loads[title].worker.saturated &&
      (loads[title].pressure ?? "normal") === "normal" &&
      machineHealth(loads[title]).level !== "critical" &&
      (loads[title].diskUsedPct == null || loads[title].diskUsedPct < 85) &&
      (loads[title].diskFreeGb == null || loads[title].diskFreeGb > 30),
  );
  return open.sort((a, b) => full(a) - full(b))[0] ?? null;
}

function loadDetails(load, health) {
  const { cpu, memory, pressure, worker } = load;
  const free = worker.freeMemoryMb;
  const verdict =
    health.level === "critical"
      ? "At limit — avoid scheduling more tasks here"
      : health.level === "warn"
        ? "Busy — consider another host"
        : "Doing OK — room for more tasks";
  const diskParts = [
    load.diskUsedPct != null && `Disk ${percent(load.diskUsedPct)} used`,
    load.diskFreeGb != null && `${Math.round(load.diskFreeGb)} GB free`,
    load.inodeUsedPct != null && `Inodes ${percent(load.inodeUsedPct)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const loadStr =
    load.loadAvg1m == null ? "" : ` · load 1m ${load.loadAvg1m.toFixed(1)}`;
  return [
    verdict,
    `CPU ${percent(cpu)} busy${worker.cpuCores ? ` of ${worker.cpuCores} cores` : ""}${loadStr}`,
    `Memory ${percent(memory)} used${free == null ? "" : ` · ${Math.round(free / 1024)} GB free`}${pressure ? ` (${pressure})` : ""}`,
    diskParts || null,
    load.iowaitPct != null && `I/O wait ${percent(load.iowaitPct)}`,
    load.processCount != null &&
      `Processes: ${load.processCount.toLocaleString()}`,
    worker.activeAgents != null && `${worker.activeAgents} active agents`,
    worker.onBattery === true && "On battery",
  ]
    .filter(Boolean)
    .join("\n");
}

function meterColor(pct, t) {
  return pct >= 90 ? t.blocked : pct >= 75 ? t.working : t.done;
}

function miniMeter(ui, t, label, pct) {
  const fillW = Math.max(
    2,
    Math.round((Math.min(100, Math.max(0, pct)) / 100) * 14),
  );
  return ui
    .h_flex()
    .flex_none()
    .gap(2)
    .items_center()
    .child(ui.div().text_size(9.5).text_color(t.dim).child(label))
    .child(
      ui
        .div()
        .flex_none()
        .w(14)
        .h(3.5)
        .rounded(2)
        .bg(t.border)
        .child(ui.div().h_full().rounded(2).w(fillW).bg(meterColor(pct, t))),
    )
    .child(
      ui
        .div()
        .text_size(9.5)
        .text_color(pct >= 75 ? meterColor(pct, t) : t.muted)
        .child(percent(pct)),
    );
}

export function machineDot(ui, connected, load, t) {
  let color = t.dim;
  if (connected) {
    const level = load ? machineHealth(load).level : "ok";
    color =
      level === "critical" ? t.blocked : level === "warn" ? t.working : t.ansi2;
  }
  return ui.div().size(6).rounded(3).flex_none().bg(color);
}

/** Inline health & vitals strip rendered on the machine's header row. */
export function loadLine(ui, t, { id, load, best }) {
  if (!load) return ui.div();
  const health = machineHealth(load);
  const pillColor =
    health.level === "critical"
      ? t.blocked
      : health.level === "warn"
        ? t.working
        : t.accent;
  const pillLabel = health.badge ?? (best ? "Best" : null);
  return ui
    .h_flex()
    .id(`machine-load-${id}`)
    .flex_none()
    .gap(5)
    .items_center()
    .text_size(9.5)
    .text_color(t.dim)
    .tooltip(loadDetails(load, health))
    .child(miniMeter(ui, t, "C", load.cpu))
    .child(miniMeter(ui, t, "M", load.memory))
    .when(Boolean(pillLabel), (el) =>
      el.child(
        ui
          .div()
          .flex_none()
          .px(4)
          .rounded(4)
          .border(1)
          .border_color(pillColor)
          .text_size(9)
          .font_medium()
          .text_color(pillColor)
          .child(pillLabel),
      ),
    );
}
