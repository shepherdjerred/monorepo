import {
  AlertListInputSchema,
  type AlertScope,
  type AlertView,
} from "#shared/schema";

/** Matcher names both Alertmanager parsers accept without quotes. */
const PLAIN_LABEL_NAME = /^[a-z_]\w*$/iu;

/** Terminals act on pasted control characters, even inside quotes. */
const CONTROL_CHARACTER = /\p{Cc}/u;

type AlertFilterParams = {
  readonly q?: string | undefined;
  readonly severity?: string | undefined;
  readonly suppression?: string | undefined;
  readonly state?: string | undefined;
  readonly watchdog?: string | undefined;
};

/** An Alertmanager quoted string: only `\`, `"`, and newline are escaped. */
function matcherString(value: string): string {
  const escaped = value
    .replaceAll("\\", String.raw`\\`)
    .replaceAll('"', String.raw`\"`)
    .replaceAll("\n", String.raw`\n`);
  return `"${escaped}"`;
}

/**
 * One literal argument for bash, zsh, and fish. fish still reads `\\` and `\'`
 * as escapes inside single quotes, so backslashes and single quotes move into
 * double quotes, where all three shells agree.
 */
function shellArgument(value: string): string {
  return `'${value.replaceAll(/['\\]/gu, (character) =>
    character === "'" ? `'"'"'` : String.raw`'"\\"'`,
  )}'`;
}

/**
 * The command that silences this alert for the chosen duration (default 2h):
 * one equality matcher per label. An alert with these labels and more is
 * silenced too. It runs `amtool` inside the Alertmanager pod, whose loopback
 * listener needs no password; the tailnet address requires one for silences.
 * Returns null when a label holds a control character, which is not safe to
 * paste into a terminal.
 */
export function silenceCommand(
  alert: {
    readonly id: string;
    readonly labels: Readonly<Record<string, string>>;
  },
  duration: "1h" | "2h" | "4h" | "8h" | "24h" = "2h",
): string | null {
  const matchers = Object.entries(alert.labels)
    // Alertmanager treats an empty label as absent and rejects a silence whose
    // matchers are all empty.
    .filter(([, value]) => value !== "")
    .map(
      ([name, value]) =>
        `${PLAIN_LABEL_NAME.test(name) ? name : matcherString(name)}=${matcherString(value)}`,
    );
  if (matchers.length === 0) return null;
  if (matchers.some((matcher) => CONTROL_CHARACTER.test(matcher))) return null;
  return [
    "kubectl --context admin@torvalds -n prometheus exec",
    "alertmanager-prometheus-kube-prometheus-alertmanager-0 -c alertmanager --",
    "amtool --alertmanager.url=http://127.0.0.1:9093 silence add",
    `--duration=${duration} --author=operator`,
    shellArgument(`--comment=Hub alert ${alert.id}`),
    ...matchers.map((matcher) => shellArgument(matcher)),
  ].join(" ");
}

/** CLI command to inspect one alert occurrence from a terminal or agent. */
export function alertInspectCommand(id: string): string {
  return `toolkit alerts show ${shellArgument(id)} --json`;
}

const WATCHDOG_ALERTNAME = "Watchdog";

function isWatchdogForcedByFilters(params: AlertFilterParams): boolean {
  if (params.severity === "unknown") return true;
  return (params.q ?? "").trim().toLowerCase().includes("watchdog");
}

export function shouldShowWatchdog(params: AlertFilterParams): boolean {
  return params.watchdog === "1" || isWatchdogForcedByFilters(params);
}

export function filterWatchdogAlerts(
  alerts: readonly AlertView[],
  params: AlertFilterParams,
): {
  visibleAlerts: readonly AlertView[];
  watchdogCount: number;
  showWatchdog: boolean;
  forcedByFilter: boolean;
} {
  const watchdogCount = alerts.filter(
    (alert) => alert.alertname === WATCHDOG_ALERTNAME,
  ).length;
  const forcedByFilter = isWatchdogForcedByFilters(params);
  const showWatchdog = params.watchdog === "1" || forcedByFilter;
  const visibleAlerts = showWatchdog
    ? alerts
    : alerts.filter((alert) => alert.alertname !== WATCHDOG_ALERTNAME);
  return { visibleAlerts, watchdogCount, showWatchdog, forcedByFilter };
}

export function watchdogToggleLabel(
  showWatchdog: boolean,
  watchdogCount: number,
): string {
  const suffix = watchdogCount > 0 ? ` (${String(watchdogCount)})` : "";
  return showWatchdog ? `Hide Watchdog${suffix}` : `Show Watchdog${suffix}`;
}

export function scopedAlertInput(params: AlertFilterParams, scope: AlertScope) {
  const s = params.suppression;
  return AlertListInputSchema.safeParse({
    limit: 100,
    scope,
    severity: params.severity,
    suppressionState:
      s === undefined || s === "" ? "none" : s === "all" ? undefined : s,
    lifecycleState: params.state ?? "open",
    search: params.q === undefined || params.q === "" ? undefined : params.q,
  });
}

/** True when any `/alerts` or `/house` URL filter differs from the default view. */
export function hasActiveAlertFilters(params: AlertFilterParams): boolean {
  return (
    (params.q !== undefined && params.q.trim().length > 0) ||
    params.severity !== undefined ||
    (params.suppression !== undefined &&
      params.suppression !== "" &&
      params.suppression !== "none") ||
    (params.state !== undefined && params.state !== "open") ||
    params.watchdog === "1"
  );
}

/** CLI command reproducing the current `/alerts` or `/house` filter view. */
export function alertsListCommand(
  scope: AlertScope,
  params: AlertFilterParams,
): string {
  const parts = ["toolkit alerts list", `--scope ${scope}`];
  if (params.state !== undefined && params.state !== "open") {
    parts.push(`--state ${params.state}`);
  }
  if (params.severity !== undefined) {
    parts.push(`--severity ${params.severity}`);
  }
  if (params.suppression === undefined || params.suppression === "") {
    parts.push("--suppression none");
  } else if (params.suppression !== "all") {
    parts.push(`--suppression ${params.suppression}`);
  }
  const search = params.q?.trim();
  if (search !== undefined && search.length > 0) {
    parts.push(`--search ${shellArgument(search)}`);
  }
  parts.push("--json");
  return parts.join(" ");
}
