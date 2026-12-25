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
 * Machine title -> { cpu, memory, pressure, worker }, only for machines that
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
      worker: w,
    };
  }
  return loads;
}

/**
 * The one of `titles` with the most room: not saturated, no memory pressure,
 * and the lowest of its fuller resource. Null unless two can be compared.
 */
export function leastBusy(titles, loads) {
  const known = [...new Set(titles)].filter((title) => loads[title]);
  if (known.length < 2) return null;
  const full = (title) => Math.max(loads[title].cpu, loads[title].memory);
  const open = known.filter(
    (title) =>
      !loads[title].worker.saturated &&
      (loads[title].pressure ?? "normal") === "normal",
  );
  return open.sort((a, b) => full(a) - full(b))[0] ?? null;
}

const percent = (n) => `${Math.round(n)}%`;

function loadDetails({ cpu, memory, pressure, worker }) {
  const free = worker.freeMemoryMb;
  return [
    `CPU ${percent(cpu)} busy${worker.cpuCores ? ` of ${worker.cpuCores} cores` : ""}`,
    `Memory ${percent(memory)} used${free == null ? "" : `, ${Math.round(free / 1024)} GB free`}`,
    pressure && `Memory pressure: ${pressure}`,
    worker.activeAgents != null && `${worker.activeAgents} active agents`,
    worker.onBattery === true && "On battery",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The line under a machine's name. */
export function loadLine(ui, t, { id, load, best }) {
  const line = ui
    .h_flex()
    .id(`machine-load-${id}`)
    .h(18)
    .flex_none()
    .pl(28)
    .pr(8)
    .gap(6)
    .items_center()
    .text_size(10.5)
    .text_color(t.dim);
  if (!load) return line.child("Load: no data");
  const tight = load.pressure === "warn" || load.pressure === "critical";
  return line
    .tooltip(loadDetails(load))
    .child(`CPU ${percent(load.cpu)} · Mem ${percent(load.memory)}`)
    .when(tight, (el) =>
      el.child(
        ui
          .div()
          .text_color(load.pressure === "critical" ? t.blocked : t.working)
          .child(
            load.pressure === "critical" ? "Memory critical" : "Memory tight",
          ),
      ),
    )
    .when(best, (el) =>
      el.child(ui.div().text_color(t.accent).child("Least busy")),
    );
}
