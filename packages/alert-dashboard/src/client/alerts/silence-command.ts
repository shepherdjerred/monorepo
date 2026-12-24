/** Matcher names both Alertmanager parsers accept without quotes. */
const PLAIN_LABEL_NAME = /^[a-z_]\w*$/iu;

/** Terminals act on pasted control characters, even inside quotes. */
const CONTROL_CHARACTER = /\p{Cc}/u;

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
 * The command that silences this alert for two hours: one equality matcher per
 * label. An alert with these labels and more is silenced too. It runs `amtool` inside the Alertmanager pod, whose
 * loopback listener needs no password; the tailnet address requires one for
 * silences. Returns null when a label holds a control character, which is not
 * safe to paste into a terminal.
 */
export function silenceCommand(alert: {
  readonly id: string;
  readonly labels: Readonly<Record<string, string>>;
}): string | null {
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
    "--duration=2h --author=operator",
    shellArgument(`--comment=Hub alert ${alert.id}`),
    ...matchers.map((matcher) => shellArgument(matcher)),
  ].join(" ");
}
