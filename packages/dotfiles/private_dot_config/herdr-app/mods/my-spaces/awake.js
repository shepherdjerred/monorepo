/// <reference path="./herdr-runtime.d.ts" />
import { exec, home, readTextFile, setShared } from "herdr";

const awakeDir = () => `${home()}/.local/state/herdr-caffeinate`;
const awakeSocket = "/var/run/herdr-awake.sock";

export const AWAKE_MODES = [
  {
    id: null,
    chip: "Off",
    label: "Allow sleep",
    detail: "Normal macOS sleep",
  },
  {
    id: "closed",
    chip: "Awake",
    label: "Keep Mac awake",
    detail: "Stays awake with the lid closed",
  },
  {
    id: "display",
    chip: "Display",
    label: "Keep Mac & display awake",
    detail: "Keeps the display on while open",
  },
];

export function awakeModeInfo(id) {
  return AWAKE_MODES.find((m) => m.id === id) ?? AWAKE_MODES[0];
}

// `ps -o comm=` / `args=` have to run in a shell: the trailing "=" is the
// header suppressor, and it has to reach ps intact.
async function caffeinateInfo(pid) {
  const [comm, args] = await Promise.all([
    exec("sh", ["-c", 'ps -p "$0" -o comm=', String(pid)]),
    exec("sh", ["-c", 'ps -p "$0" -o args=', String(pid)]),
  ]);
  return {
    comm: comm.code === 0 ? comm.stdout.trim() : "",
    args: args.code === 0 ? args.stdout.trim() : "",
  };
}

async function lidAwake(command) {
  const result = await exec("/bin/sh", [
    "-c",
    'if [ -S "$2" ]; then printf "%s" "$1" | /usr/bin/nc -U -w 3 "$2"; else printf unavailable; fi',
    "herdr-awake",
    command,
    awakeSocket,
  ]);
  const response = result.stdout.trim();
  if (result.code === 0) {
    if (
      response === "awake" ||
      response === "off" ||
      response === "unavailable"
    )
      return response;
    if (response.startsWith("error: ")) throw new Error(response.slice(7));
  }
  throw new Error("Could not contact the Herdr Awake helper.");
}

async function displayAwake() {
  const text = await readTextFile(`${awakeDir()}/pid`);
  const pid = Number.parseInt((text ?? "").trim(), 10);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const info = await caffeinateInfo(pid);
  return (
    info.comm.split("/").at(-1) === "caffeinate" &&
    info.args.split(/\s+/u).includes("-dims")
  );
}

export async function readAwake() {
  const status = await lidAwake("?");
  let mode = status === "awake" ? "closed" : null;
  if (mode === null && (await displayAwake())) mode = "display";
  setShared("herdr.awakeMode", mode);
}

async function startDisplayAwake() {
  // Detach caffeinate and wait for it to replace the Perl child.
  const result = await exec("sh", [
    "-c",
    'mkdir -p "$0" && chmod 700 "$0" || exit 1; pid=$(/usr/bin/perl -MPOSIX -e \'my $p=fork(); die unless defined $p; if ($p==0) { POSIX::setsid(); open STDIN,"<","/dev/null"; open STDOUT,">","/dev/null"; open STDERR,">","/dev/null"; exec "/usr/bin/caffeinate", @ARGV or POSIX::_exit(1); } print $p;\' -- -dims); [ -n "$pid" ] || exit 1; i=0; while [ "$i" -lt 20 ]; do comm=$(ps -p "$pid" -o comm=); case "$comm" in *caffeinate) break ;; esac; sleep 0.025; i=$((i+1)); done; printf "%s\n" "$pid" > "$0/pid" && chmod 600 "$0/pid"',
    awakeDir(),
  ]);
  if (result.code !== 0 || !(await displayAwake())) {
    throw new Error("Could not start caffeinate for Display mode.");
  }
}

async function stopDisplayAwake() {
  const pidfile = `${awakeDir()}/pid`;
  const text = await readTextFile(pidfile);
  const pid = Number.parseInt((text ?? "").trim(), 10);
  if (Number.isInteger(pid) && pid > 0) {
    const info = await caffeinateInfo(pid);
    if (info.comm.split("/").at(-1) === "caffeinate") {
      await exec("kill", [String(pid)]);
    }
  }
  await exec("rm", ["-f", pidfile]);
}

export async function changeAwakeMode(id) {
  const response = await lidAwake(id === "closed" ? "1" : "0");
  if (id === "closed" && response !== "awake") {
    throw new Error(
      "Install the Herdr Awake helper to keep the Mac awake with the lid closed.",
    );
  }
  await stopDisplayAwake();
  if (id === "display") await startDisplayAwake();
  await readAwake();
}
