// Workspace spaces: stable colored avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  spaces,
  machines,
  panes,
  terminals,
  run,
  props,
  openOverlay,
  closeOverlay,
  exec,
  hc,
  home,
  readTextFile,
  theme,
  shared,
  setShared,
  watchFolder,
  window,
  layout,
  checking,
} from "herdr";
import { readdir } from "fs/promises";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
// Providers hidden in the agent filter ("agents.providerHidden", which
// my-agents also updates automatically when Brim reports a limit): a space
// whose chats all belong to hidden providers is left out, unless it's active.
// Brim's provider ids, by the app an agent reports, its program's key, or, for a
// terminal that reports neither (Windows codex), the programs it was started with.
const PROVIDER = {
  "claude-code": "claude-code",
  claude: "claude-code",
  codex: "codex",
  antigravity: "antigravity",
  agy: "antigravity",
  gemini: "antigravity",
  cursor: "cursor",
  "cursor-agent": "cursor",
  grok: "grok",
  "grok-build": "grok",
  kimi: "kimi",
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
function allAtLimit(s, ps, argvOf, limits) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  const provider = (p) =>
    PROVIDER[p.app] ??
    PROVIDER[p.program?.key] ??
    PROVIDER[fromArgv(argvOf.get(p.terminal) ?? [])];
  const mine = ps.filter(
    (p) => tabs.has(p.tab) && (p.program?.agent || provider(p)),
  );
  return mine.length > 0 && mine.every((p) => limits[provider(p)]);
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
const folderBase = (folder) => {
  const parts = String(folder ?? "")
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/);
  return parts[parts.length - 1] ?? "";
};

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
const MACHINE_ORDER = {
  MacBook: 1,
  Karpathy: 2,
  Windows: 3,
  Jobs: 4,
};

function hostKey(value) {
  if (value == null) return "";
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");
}

function machineTitle(name, info, localHost, platform) {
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

function machineIconPath(name, info, platform) {
  const icon = machineIcon(name, info, platform);
  return icon
    ? `mods/my-agents/${icon}.svg`
    : `mods/workspace-chrome/${name ? "server" : "monitor"}.svg`;
}

// A named space keeps its name. Otherwise a generated tab title, never the
// branch, the checkout folder, or a positional name like "1".
function spaceLabel(w) {
  if (w.named) return w.name;
  const folder = folderBase(w.folder);
  const branch = w.branch ?? "";
  const tab = (w.tabs ?? []).find((item) => {
    if (!item.named || /^\d+$/.test(item.name ?? "")) return false;
    const title = item.name.trim().toLowerCase();
    if (!title) return false;
    if (folder && title === folder.toLowerCase()) return false;
    if (branch && title === branch.toLowerCase()) return false;
    return true;
  });
  return tab?.name || w.name;
}

const STEP_LABEL = {
  request: "Preparing",
  naming: "Naming",
  branch: "Choosing a branch",
  worktree: "Creating checkout",
  space: "Opening",
  message: "Starting the agent",
};
const JOB_ID_PATTERN = /^[\w-]{1,80}$/;
const activeDir = () => `${home()}/.local/state/herdr-worktree/active`;
const awakeDir = () => `${home()}/.local/state/herdr-caffeinate`;

const AWAKE_MODES = [
  {
    id: null,
    chip: "Off",
    label: "Allow sleep",
    detail: "Normal macOS sleep",
    flags: null,
  },
  {
    id: "ims",
    chip: "Awake",
    label: "Keep Mac awake",
    detail: "System & disk awake; display may sleep",
    flags: "-ims",
  },
  {
    id: "dims",
    chip: "Display",
    label: "Keep Mac & display awake",
    detail: "Prevents display, disk, and system sleep",
    flags: "-dims",
  },
];

function awakeModeInfo(id) {
  return AWAKE_MODES.find((m) => m.id === id) ?? AWAKE_MODES[0];
}

function firstLine(text) {
  return String(text ?? "")
    .trim()
    .split(/\r?\n/)[0]
    ?.trim();
}

// Windows has no kill or sleep on PATH; tasklist and PowerShell stand in.
async function running(pid) {
  if (window().platform !== "windows")
    return (await exec("kill", ["-0", String(pid)])).code === 0;
  const r = await exec("tasklist", [
    "/FI",
    `PID eq ${pid}`,
    "/FO",
    "CSV",
    "/NH",
  ]);
  return r.code === 0 && r.stdout.includes(`"${pid}"`);
}

async function pause() {
  if (window().platform !== "windows") await exec("sleep", ["2"]);
  else
    await exec("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Start-Sleep -Seconds 2",
    ]);
}
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = {
  ansi6: "#22a99a",
  ansi3: "#e3814f",
  ansi4: "#5b8def",
  ansi5: "#8b7cf6",
  ansi2: "#3fae6a",
  ansi1: "#d9649a",
};

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    if (props()?.awakeMenu) {
      this.menuHandle = cx.focus_handle();
      this.menuAt = -1;
      this.awakeBusy = false;
      this.awakeMode = shared("herdr.awakeMode") ?? null;
      this.menuHandle.focus();
      if (!checking()) {
        cx.spawn(async (cx) => {
          try {
            await this.readAwake();
          } catch {}
          cx.notify();
        });
      }
      return;
    }
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.publishedCheckouts = JSON.stringify(
      shared("worktree.checkouts") ?? {},
    );
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.machines = [];
    this.hostName = null;
    this.jobs = [];
    this.retrying = new Map();
    this.confirmDismiss = null;
    this.awakeMode = null;
    this.awakeBusy = false;
    this.folded = new Set(
      JSON.parse(localStorage.getItem("machines.folded") ?? "[]"),
    );
    if (checking()) return;
    this.refreshMachines(cx);
    this.watchJobs(cx);
    cx.timer.every(15000, (cx) => this.refreshMachines(cx));
    // `git status` walks the whole tree, on another machine a process there:
    // only when its answer could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id))) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    let placesChanged = Object.keys(this.at).length !== Object.keys(at).length;
    for (const [id, k] of Object.entries(at)) {
      if (this.at[id] !== k) placesChanged = true;
      if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    }
    this.at = at;
    if (placesChanged) this.publishCheckouts();
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] =
        p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane])
        this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false)
        for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (
          asks &&
          !this.folded.has(JSON.parse(k)[0]) &&
          now - (this.checked[k] ?? 0) > FALLBACK
        )
          due.add(k);
      }
    }
    return due;
  }

  publishCheckouts() {
    const checkouts = {};
    for (const key of Object.values(this.at)) {
      const info = this.git[key];
      if (info) checkouts[key] = info.linked ? "linked" : "main";
    }
    const encoded = JSON.stringify(checkouts);
    if (encoded !== this.publishedCheckouts) {
      this.publishedCheckouts = encoded;
      setShared("worktree.checkouts", checkouts);
    }
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [
      key,
      ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : []),
    ];
  }

  refreshMachines(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0)
          this.machines = (JSON.parse(r.stdout).machines ?? []).filter(
            (m) => !m.temporary,
          );
      } catch {}
      if (this.hostName == null) {
        try {
          const host = await exec("hostname");
          const name = host.stdout.trim().replace(/\.local$/, "");
          if (host.code === 0 && name) this.hostName = name;
        } catch {}
      }
      try {
        await this.loadJobs();
      } catch {}
      if (this.caffeinateHere(null)) {
        try {
          await this.readAwake();
        } catch {}
      }
      cx.notify();
    });
  }

  // Runs the dialog started, on this computer, until the worker deletes them
  // (or until a failed run is retried or dismissed).
  async loadJobs() {
    let names;
    try {
      names = await readdir(activeDir());
    } catch {
      this.jobs = [];
      this.retrying.clear();
      return;
    }
    const jobs = [];
    const seenIds = new Set();
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -".json".length);
      if (!JOB_ID_PATTERN.test(id)) continue;
      const text = await readTextFile(`${activeDir()}/${name}`);
      if (!text) continue;
      let job;
      try {
        job = JSON.parse(text);
      } catch {
        continue;
      }
      if (!job || typeof job.repo !== "string") continue;
      if (job.status === "failed") {
        if (job.request && typeof job.request === "object") {
          jobs.push({ ...job, id });
          seenIds.add(id);
          if (
            this.retrying.has(id) &&
            (job.failedAt ?? "") !== this.retrying.get(id)
          ) {
            this.retrying.delete(id);
          }
        }
        continue;
      }
      if (typeof job.pid !== "number") continue;
      if (!(await running(job.pid))) continue;
      jobs.push({ ...job, status: "running", id });
      seenIds.add(id);
      this.retrying.delete(id);
    }
    for (const id of [...this.retrying.keys()]) {
      if (!seenIds.has(id)) this.retrying.delete(id);
    }
    jobs.sort((a, b) => {
      const af = a.status === "failed" ? 1 : 0;
      const bf = b.status === "failed" ? 1 : 0;
      if (af !== bf) return af - bf;
      return String(b.failedAt ?? "").localeCompare(String(a.failedAt ?? ""));
    });
    this.jobs = jobs;
  }

  retryJob(job, cx) {
    if (!job?.request || !JOB_ID_PATTERN.test(job.id)) return;
    if (this.retrying.has(job.id)) return;
    this.retrying.set(job.id, job.failedAt ?? "");
    cx.notify();
    const payload = { ...job.request, retryId: job.id };
    cx.spawn(async (cx) => {
      try {
        let result;
        if (window()?.platform === "windows") {
          const quoted = (s) => `'${s.replaceAll("'", "''")}'`;
          result = await exec("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            [
              `$env:HERDR_WORKTREE_REQUEST = ${quoted(JSON.stringify(payload))}`,
              `$psi = New-Object System.Diagnostics.ProcessStartInfo`,
              `$psi.FileName = 'bun'`,
              `$psi.Arguments = ${quoted(`"${home()}/bin/herdr-new-worktree.ts" --request-env`)}`,
              `$psi.WorkingDirectory = ${quoted(home())}`,
              `$psi.UseShellExecute = $false`,
              `$psi.CreateNoWindow = $true`,
              `[System.Diagnostics.Process]::Start($psi) | Out-Null`,
            ].join("; "),
          ]);
        } else {
          result = await exec("sh", [
            "-c",
            'test -x "$0" || exit 1; nohup "$0" "$1" >/dev/null 2>&1 &',
            `${home()}/bin/herdr-new-worktree`,
            JSON.stringify(payload),
          ]);
        }
        if (result.code !== 0) {
          this.retrying.delete(job.id);
          cx.notify();
        }
      } catch {
        this.retrying.delete(job.id);
        cx.notify();
      }
    });
  }

  editFailedJob(job) {
    if (!job?.request || !JOB_ID_PATTERN.test(job.id)) return;
    openOverlay({
      mod: "my-worktree",
      kind: "dialog",
      width: 640,
      height: 540,
      props: {
        action: "new",
        folder: job.request.repoTop || job.request.repoMain,
        ...(job.request.machine ? { machine: job.request.machine } : {}),
        ...(job.request.branch ? { branch: job.request.branch } : {}),
        ...(job.request.argv ? { argv: job.request.argv } : {}),
        ...(job.request.tab ? { tab: job.request.tab } : {}),
        retryId: job.id,
        retry: {
          step: job.step,
          error: job.error,
          title: job.title ?? null,
          branch: job.branch ?? null,
          request: job.request,
        },
      },
    });
  }

  dismissJob(job, cx) {
    if (!JOB_ID_PATTERN.test(job?.id ?? "")) return;
    if (this.confirmDismiss !== job.id) {
      const id = job.id;
      this.confirmDismiss = id;
      cx.notify();
      cx.timer.after(4000, (cx) => {
        if (this.confirmDismiss === id) {
          this.confirmDismiss = null;
          cx.notify();
        }
      });
      return;
    }
    this.confirmDismiss = null;
    const file = `${activeDir()}/${job.id}.json`;
    this.retrying.delete(job.id);
    this.jobs = (this.jobs ?? []).filter((item) => item.id !== job.id);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (window()?.platform === "windows") {
          await exec("cmd.exe", [
            "/d",
            "/c",
            "del",
            "/f",
            "/q",
            file.replaceAll("/", "\\"),
          ]);
        } else {
          await exec("rm", ["-f", file]);
        }
      } catch {}
      await this.loadJobs();
      cx.notify();
    });
  }

  watchJobs(cx) {
    cx.spawn(async (cx) => {
      // The worker makes the folder on its first run; make it now so there is
      // something to watch until then. Mods may only write under
      // ~/.config/herdr-app, so this goes through exec.
      try {
        await (window().platform === "windows"
          ? exec("cmd.exe", [
              "/d",
              "/c",
              "mkdir",
              activeDir().replaceAll("/", "\\"),
            ])
          : exec("mkdir", ["-p", "-m", "700", activeDir()]));
      } catch {}
      for (;;) {
        try {
          await this.loadJobs();
          cx.notify();
          await watchFolder(activeDir());
        } catch {
          // Not watchable after all. Don't spin.
          await pause();
        }
      }
    });
  }

  caffeinateHere(m) {
    return (
      m == null &&
      window().platform === "macos" &&
      machineTitle(null, null, this.hostName, window().platform) === "MacBook"
    );
  }

  // `ps -o comm=` / `args=` have to run in a shell: the trailing "=" is the
  // header suppressor, and it has to reach ps intact.
  async caffeinateInfo(pid) {
    const [comm, args] = await Promise.all([
      exec("sh", ["-c", 'ps -p "$0" -o comm=', String(pid)]),
      exec("sh", ["-c", 'ps -p "$0" -o args=', String(pid)]),
    ]);
    return {
      comm: comm.code === 0 ? comm.stdout.trim() : "",
      args: args.code === 0 ? args.stdout.trim() : "",
    };
  }

  async readAwake() {
    const text = await readTextFile(`${awakeDir()}/pid`);
    const pid = Number.parseInt(String(text ?? "").trim(), 10);
    if (!Number.isInteger(pid) || pid <= 0) {
      this.awakeMode = null;
      setShared("herdr.awakeMode", null);
      return;
    }
    const info = await this.caffeinateInfo(pid);
    if (!/(^|\/)caffeinate$/.test(info.comm)) {
      this.awakeMode = null;
      setShared("herdr.awakeMode", null);
      return;
    }
    const hasDisplay = /(?:^|\s)-[a-z]*d[a-z]*(?:\s|$)/.test(info.args);
    this.awakeMode = hasDisplay ? "dims" : "ims";
    setShared("herdr.awakeMode", this.awakeMode);
  }

  async startAwake(flags) {
    await this.stopAwake();
    const dir = awakeDir();
    // Fork and setsid inside perl, then wait briefly until the child execs
    // /usr/bin/caffeinate so readAwake() never races perl startup.
    await exec("sh", [
      "-c",
      'mkdir -p "$0" && chmod 700 "$0"; pid=$(perl -MPOSIX -e \'my $p=fork(); die unless defined $p; if ($p==0) { POSIX::setsid(); open STDIN,"<","/dev/null"; open STDOUT,">","/dev/null"; open STDERR,">","/dev/null"; exec "/usr/bin/caffeinate", @ARGV or POSIX::_exit(1); } print $p;\' "$1"); [ -n "$pid" ] || exit 1; i=0; while [ "$i" -lt 20 ]; do comm=$(ps -p "$pid" -o comm=); case "$comm" in *caffeinate) break ;; esac; sleep 0.025; i=$((i+1)); done; printf "%s\n" "$pid" > "$0/pid" && chmod 600 "$0/pid"',
      dir,
      flags,
    ]);
  }

  async stopAwake() {
    const pidfile = `${awakeDir()}/pid`;
    const text = await readTextFile(pidfile);
    const pid = Number.parseInt(String(text ?? "").trim(), 10);
    if (Number.isInteger(pid) && pid > 0) {
      const info = await this.caffeinateInfo(pid);
      if (/(^|\/)caffeinate$/.test(info.comm))
        await exec("kill", [String(pid)]);
    }
    await exec("rm", ["-f", pidfile]);
  }

  setAwakeMode(id, cx, closeOnDone = false) {
    if (this.awakeBusy) return;
    const mode = awakeModeInfo(id);
    this.awakeBusy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (mode.flags) await this.startAwake(mode.flags);
        else await this.stopAwake();
        await this.readAwake();
      } catch {}
      this.awakeBusy = false;
      if (closeOnDone) closeOverlay(props()?.overlay);
      cx.notify();
    });
  }

  openAwakeMenu() {
    openOverlay({
      mod: "my-spaces",
      kind: "popup",
      width: 270,
      height: 174,
      props: { awakeMenu: true },
    });
  }

  awakeMenu(t) {
    const current = shared("herdr.awakeMode") ?? this.awakeMode ?? null;
    const pick = (mode, cx) => this.setAwakeMode(mode.id, cx, true);
    return v_flex()
      .track_focus(this.menuHandle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(props()?.overlay);
          cx.stop_propagation();
          return;
        }
        const n = AWAKE_MODES.length;
        if (e.key === "down" || e.key === "up") {
          this.menuAt =
            this.menuAt < 0
              ? e.key === "down"
                ? 0
                : n - 1
              : (this.menuAt + (e.key === "down" ? 1 : n - 1)) % n;
          cx.stop_propagation();
          cx.notify();
        } else if (e.key === "enter" && this.menuAt >= 0) {
          pick(AWAKE_MODES[this.menuAt], cx);
          cx.stop_propagation();
        }
      })
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.5)
      .child(
        div()
          .px(8)
          .pt(4)
          .pb(6)
          .text_size(11)
          .text_color(t.dim)
          .child("Keep Mac awake (caffeinate)"),
      )
      .children(
        AWAKE_MODES.map((mode, i) => {
          const active = current === mode.id;
          return h_flex()
            .id(`awake-mode-${mode.id ?? "off"}`)
            .h(42)
            .px(8)
            .gap(8)
            .rounded(7)
            .items_center()
            .cursor_pointer()
            .when(i === this.menuAt, (el) => el.bg(t.selected))
            .when(i !== this.menuAt, (el) => el.hover((s) => s.bg(t.hover)))
            .on_click((_e, cx) => pick(mode, cx))
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .child(
                  div()
                    .truncate()
                    .text_color(active && mode.id ? t.accent : t.foreground)
                    .when(active, (el) => el.font_semibold())
                    .child(mode.label),
                )
                .child(
                  div()
                    .truncate()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(mode.detail),
                ),
            )
            .when(active, (el) =>
              el.child(
                svg("mods/workspace-chrome/check.svg")
                  .size(14)
                  .flex_none()
                  .text_color(mode.id ? t.accent : t.foreground),
              ),
            );
        }),
      );
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      const used = new Set(
        Object.values(this.git)
          .filter(Boolean)
          .map((g) => JSON.parse(g.repo))
          .filter(([on]) => !on)
          .map(([, repo]) => repo),
      );
      for (const repo of this.watching)
        if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // No optional locks: a status that touched the index would wake the watch again.
      // Writes nothing under .git (index lock, fsmonitor cookie): watch() would wake on it.
      const r = await exec(
        "git",
        [
          "--no-optional-locks",
          "-c",
          "core.fsmonitor=false",
          "status",
          "--porcelain=v2",
          "--branch",
        ],
        { cwd, on },
      );
      if (r.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = await exec("git", ["rev-parse", "--show-toplevel"], {
        cwd,
        on,
      });
      const common = await exec(
        "git",
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        { cwd, on },
      );
      const repo = common.stdout.trim();
      if (top.code !== 0 || common.code !== 0 || !repo)
        throw new Error("Could not identify the Git checkout");
      const name = repo.endsWith("/.git")
        ? base(repo.slice(0, -5))
        : base(repo).replace(/\.git$/, "");
      const info = {
        name,
        branch: null,
        ahead: 0,
        behind: 0,
        repo: JSON.stringify([on, repo]),
        linked: repo !== `${top.stdout.trim()}/.git`,
      };
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
        else if (line.startsWith("# branch.ab ")) {
          const [a, b] = line.slice(12).split(" ");
          info.ahead = Math.abs(parseInt(a, 10)) || 0;
          info.behind = Math.abs(parseInt(b, 10)) || 0;
        }
      }
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    } finally {
      this.publishCheckouts();
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo))
            this.refreshGit(
              Object.keys(this.git).filter((k) => this.git[k]?.repo === mine),
              cx,
            );
        }
      } catch {
        this.watching.delete(repo);
      }
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({
      mod: "my-menu",
      kind: "popup",
      width: 220,
      height: 330,
      props: { tab: "space", target: { id: w.id } },
    });
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(),
      ps = panes();
    const ready = (w) =>
      this.shown.has(w.id) ||
      where(w, ps) in this.git ||
      Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp)
      if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const limits = {};
    const hiddenProviders = shared("agents.providerHidden");
    if (Array.isArray(hiddenProviders)) {
      for (const p of hiddenProviders) {
        if (typeof p === "string")
          limits[p] = { reason: "filtered", resetsIn: null };
      }
    }
    const hiding = Object.keys(limits).length > 0;
    const argvOf = new Map(
      hiding ? terminals().map((k) => [k.address, k.argv ?? []]) : [],
    );
    const list = sp
      .map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }))
      .filter(
        (r) =>
          this.shown.has(r.w.id) &&
          !(hiding && !r.w.active && allAtLimit(r.w, ps, argvOf, limits)),
      );
    const mains = new Set(
      list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo),
    );
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) =>
        out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }),
      );
    }
    return out;
  }

  jobsFor(m) {
    return (this.jobs ?? []).filter((job) => (job.machine ?? null) === m);
  }

  // In-progress worktrees sit under their repo, or under the machine when that
  // group is not in the list yet. Hidden while the sidebar is collapsed.
  rowsWithJobs(rows, m, collapsed, t, draw) {
    if (collapsed) return rows.map(draw);
    const jobs = this.jobsFor(m);
    const matched = new Set();
    const drawn = [];
    for (const row of rows) {
      drawn.push(draw(row));
      if (row.tree || !row.g?.name) continue;
      for (const job of jobs) {
        if (job.repo !== row.g.name || matched.has(job.id)) continue;
        matched.add(job.id);
        drawn.push(this.jobRow(job, t));
      }
    }
    const loose = jobs
      .filter((job) => !matched.has(job.id))
      .map((job) => this.jobRow(job, t));
    return [...loose, ...drawn];
  }

  jobRow(job, t) {
    const failed = job.status === "failed" && !this.retrying.has(job.id);
    if (!failed) {
      return h_flex()
        .id(`worktree-job-${job.id}`)
        .h(28)
        .flex_none()
        .px(8)
        .items_center()
        .child(
          h_flex()
            .pl(22)
            .gap(9)
            .flex_1()
            .min_w(0)
            .items_center()
            .child(
              svg("mods/workspace-chrome/spinner.svg")
                .size(13)
                .flex_none()
                .text_color(t.dim)
                .spin(900),
            )
            .child(
              div()
                .flex_shrink(0)
                .max_w(150)
                .truncate()
                .text_color(t.foreground)
                .child(job.title || "New worktree"),
            )
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(11.5)
                .text_color(t.dim)
                .child(
                  this.retrying.has(job.id)
                    ? "Retrying"
                    : (STEP_LABEL[job.step] ?? ""),
                ),
            ),
        );
    }
    const label =
      job.title ||
      firstLine(job.request?.message) ||
      job.branch ||
      "New worktree";
    const stepText = STEP_LABEL[job.step] ?? job.step ?? "worktree";
    const promptPreview = job.request?.message
      ? `Prompt: ${job.request.message.slice(0, 240)}`
      : null;
    const tip = [
      `Failed (${stepText}): ${job.error || "Unknown error"}`,
      promptPreview,
      "Click to edit & retry",
    ]
      .filter(Boolean)
      .join("\n");
    return h_flex()
      .id(`worktree-job-${job.id}`)
      .h(28)
      .flex_none()
      .px(8)
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(tip)
      .on_click(() => this.editFailedJob(job))
      .child(
        h_flex()
          .pl(22)
          .gap(7)
          .flex_1()
          .min_w(0)
          .items_center()
          .child(
            div()
              .size(14)
              .flex_none()
              .rounded(7)
              .bg(t.blocked)
              .text_color(t.background)
              .text_size(10)
              .font_semibold()
              .flex()
              .items_center()
              .justify_center()
              .child("!"),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_color(t.blocked)
              .child(label),
          )
          .child(
            div()
              .id(`retry-job-${job.id}`)
              .size(20)
              .flex_none()
              .rounded(4)
              .flex()
              .items_center()
              .justify_center()
              .text_size(12.5)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.selected))
              .tooltip("Retry now")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.retryJob(job, cx);
              })
              .child("\u21bb"),
          )
          .child(
            div()
              .id(`dismiss-job-${job.id}`)
              .when(this.confirmDismiss === job.id, (el) =>
                el
                  .h(20)
                  .px(6)
                  .rounded(4)
                  .bg(t.blocked)
                  .text_size(10.5)
                  .font_semibold()
                  .text_color(t.accent_foreground)
                  .tooltip("Click again to delete saved prompt")
                  .child("Dismiss?"),
              )
              .when(this.confirmDismiss !== job.id, (el) =>
                el
                  .size(20)
                  .rounded(4)
                  .hover((s) => s.bg(t.selected))
                  .tooltip("Dismiss")
                  .child(
                    svg("mods/workspace-chrome/x.svg")
                      .size(12)
                      .text_color(t.dim),
                  ),
              )
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .cursor_pointer()
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.dismissJob(job, cx);
              }),
          ),
      );
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const draw = (r) => (collapsed ? this.compact(r, t) : this.row(r, t));
    const platform = window()?.platform;
    const titleOf = (name) =>
      machineTitle(
        name,
        this.machines.find((m) => m.name === name),
        this.hostName,
        platform,
      );
    const rankOf = (name) => MACHINE_ORDER[titleOf(name)] ?? 99;
    const remote = [
      ...new Set([
        ...rows.map((r) => r.w.machine).filter(Boolean),
        ...this.machines.map((m) => m.name),
      ]),
    ].sort(
      (a, b) => rankOf(a) - rankOf(b) || titleOf(a).localeCompare(titleOf(b)),
    );
    const loading = (m) => {
      const layout = machines().find((k) => k.name === m)?.layout;
      return (
        layout === "loading" ||
        (!layout &&
          this.machines.some((k) => k.name === m && k.state === "connected")) ||
        spaces().some((s) => (s.machine ?? null) === m && !this.shown.has(s.id))
      );
    };
    const loadingRow = (m) =>
      div()
        .id(`machine-loading-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(8)
        .text_size(12)
        .text_color(t.dim)
        .child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      const jobs = this.rowsWithJobs(rows, null, collapsed, t, draw);
      return loading(null) && !rows.length ? [loadingRow(null), ...jobs] : jobs;
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const machine = this.machines.find((k) => k.name === m);
      const connected = !m || machine?.state === "connected";
      const folded = this.folded.has(m);
      const head = h_flex()
        .id(`machine-${m ?? "local"}`)
        .h(26)
        .flex_none()
        .px(collapsed ? 2 : 8)
        .gap(7)
        .items_center()
        .text_size(11)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem(
            "machines.folded",
            JSON.stringify([...this.folded]),
          );
          cx.notify();
        })
        .child(
          svg(machineIconPath(m, machine, window().platform))
            .size(13)
            .flex_none()
            .text_color(t.dim),
        )
        .when(!collapsed, (el) =>
          el
            .child(
              div()
                .flex_1()
                .truncate()
                .child(
                  machineTitle(m, machine, this.hostName, window().platform),
                ),
            )
            .when(!connected, (el) =>
              el.child(
                div()
                  .flex_none()
                  .child((machine?.state ?? "asleep").replace(/_/g, " ")),
              ),
            )
            .when(connected && this.caffeinateHere(m), (el) => {
              const mode = awakeModeInfo(
                shared("herdr.awakeMode") ?? this.awakeMode,
              );
              const on = mode.id !== null;
              return el.child(
                h_flex()
                  .id("machine-awake")
                  .flex_none()
                  .gap(3)
                  .px(6)
                  .py(1)
                  .rounded(5)
                  .items_center()
                  .border(1)
                  .border_color(on ? t.accent : t.border)
                  .bg(on ? t.accent + "1a" : t.background)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .tooltip(`${mode.label} — ${mode.detail}`)
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.openAwakeMenu();
                  })
                  .child(
                    div()
                      .text_size(10.5)
                      .text_color(on ? t.accent : t.dim)
                      .when(on, (el) => el.font_semibold())
                      .child(mode.chip),
                  )
                  .child(
                    div()
                      .text_size(9.5)
                      .text_color(on ? t.accent : t.dim)
                      .child("\u25be"),
                  ),
              );
            })
            .when(connected, (el) =>
              el.child(
                div()
                  .id(`machine-add-${m ?? "local"}`)
                  .flex_none()
                  .px(4)
                  .rounded(4)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    run("space.new", m ? { machine: m } : {});
                  })
                  .child("+"),
              ),
            )
            .child(
              div()
                .size(6)
                .rounded(3)
                .flex_none()
                .bg(connected ? t.ansi2 : t.dim),
            )
            .child(
              svg(
                `mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`,
              )
                .size(11)
                .flex_none(),
            ),
        );
      const empty = h_flex()
        .id(`machine-new-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(8)
        .gap(7)
        .items_center()
        .rounded(7)
        .text_size(12)
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", m ? { machine: m } : {}))
        .child(svg("mods/workspace-chrome/plus.svg").size(12))
        .when(!collapsed, (el) => el.child("New space there"));
      return [
        head,
        ...(folded
          ? []
          : mine.length
            ? this.rowsWithJobs(mine, m, collapsed, t, draw)
            : [
                ...this.rowsWithJobs([], m, collapsed, t, draw),
                loading(m) ? loadingRow(m) : empty,
              ]),
      ];
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". `name` is
  // the checkout folder, so a titled space does not also print its branch.
  // master/main go: nearly every space is on one.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const same = (a) => a.toLowerCase() === name.toLowerCase();
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_1()
      .min_w(0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) =>
        el.child(div().min_w(0).truncate().child(where)),
      )
      .when(g.ahead > 0, (el) =>
        el.child(
          div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`),
        ),
      )
      .when(g.behind > 0, (el) =>
        el.child(
          div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`),
        ),
      );
  }

  row({ w, i, g, tree }, t) {
    const on = w.active;
    const label = spaceLabel(w);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(
        this.pressed !== null && this.over === i && this.pressed !== i,
        (el) => el.border_t(2).border_color(t.accent),
      )
      .on_mouse_down("left", () => {
        this.pressed = i;
        this.over = i;
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        this.pressed = null;
        if (from !== null && from !== i)
          run("space.move", { id: spaces()[from].id, index: i + 1 });
        else run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), (el) =>
            el
              .pl(22)
              .child(
                svg("mods/workspace-chrome/branch.svg")
                  .size(13)
                  .text_color(t.dim),
              ),
          )
          .when(!tree, (el) =>
            el.child(
              h_flex()
                .size(18)
                .flex_none()
                .rounded(5)
                .bg(fill)
                .items_center()
                .justify_center()
                .text_size(10.5)
                .font_bold()
                .text_color(t.accent_foreground)
                .child([...label][0]?.toUpperCase() ?? "?"),
            ),
          )
          .child(
            div()
              .flex_shrink(0)
              .max_w(150)
              .truncate()
              .text_color(t.foreground)
              .child(label),
          )
          .child(
            g
              ? this.gitTail(g, tree, folderBase(w.folder) || w.name, t)
              : div().flex_1(),
          ),
      );
  }

  compact({ w, i }, t) {
    return h_flex()
      .id(`space-${w.id}`)
      .h(26)
      .flex_none()
      .justify_center()
      .gap(4)
      .when(w.active, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("space.select", { id: w.id }))
      .child(
        div()
          .text_color(w.active ? t.foreground : t.muted)
          .child(String(i + 1)),
      )
      .child(div().text_color(tone(t, w.status)).child(glyph(w.status)));
  }

  render() {
    const t = theme();
    if (props()?.awakeMenu) return this.awakeMenu(t);
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map((p) => p.id));
    const kept = Object.fromEntries(
      Object.entries(shared("space.colors") ?? {}).filter(([id]) =>
        ids.has(id),
      ),
    );
    let changed =
      Object.keys(kept).length !==
      Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = (c) => Object.values(kept).filter((v) => v === c).length;
      kept[p.id] = palette.reduce((best, c) =>
        uses(c) < uses(best) ? c : best,
      );
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .child(
        h_flex()
          .h(31)
          .pl(16)
          .pr(10)
          .items_center()
          .justify_between()
          .text_size(11.5)
          .text_color(t.dim)
          .when(!collapsed, (el) => el.child("Spaces"))
          .child(
            div()
              .id("space-new")
              .p(4)
              .rounded(5)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => run("space.new"))
              .child("+"),
          ),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(14)
          .overflow_y_scrollbar()
          .mode("always")
          .on_mouse_up("left", (_e, cx) => {
            this.pressed = null;
            cx.notify();
          })
          .children(this.grouped(t, collapsed)),
      );
  }
}
