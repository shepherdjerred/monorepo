import type { ActionInput, WaitInput } from "#contract/schemas.ts";

const MAX_TEXT = 500;
const URL_RE = /\b(?:https?|wss?|blob|data|file):[^\s"'<>)\]]+/giu;

/** An address without credentials, query, or fragment, which can hold secrets. */
export function reportUrl(raw: string): string {
  const parsed = URL.parse(raw);
  if (parsed === null) return "[invalid address]";
  if (parsed.protocol === "blob:" || parsed.protocol === "data:") {
    return `${parsed.protocol}[omitted]`;
  }
  const host = parsed.host === "" ? "" : `//${parsed.host}`;
  return `${parsed.protocol}${host}${parsed.pathname}`.slice(0, MAX_TEXT);
}

/**
 * The first line of a message, with every address shortened. Later lines of a
 * browser error repeat its call log, which quotes the text that was typed.
 */
export function reportText(raw: string): string {
  const [first = ""] = raw.trim().split("\n", 1);
  return first.replaceAll(URL_RE, (url) => reportUrl(url)).slice(0, MAX_TEXT);
}

/** Names each ref by its role and label, which people can recognise. */
export function refLabels(
  nodes: readonly {
    readonly ref?: string | undefined;
    readonly role: string;
    readonly name?: string | undefined;
  }[],
): ReadonlyMap<string, string> {
  return new Map(
    nodes.flatMap(({ ref, role, name }) => {
      if (ref === undefined) return [];
      const label = reportText(name ?? "").slice(0, 60);
      return [[ref, label === "" ? role : `${role} "${label}"`] as const];
    }),
  );
}

/** Names an action without the text it types or the option it selects. */
export function describeAction(
  input: ActionInput,
  labels: ReadonlyMap<string, string> = new Map(),
): string {
  const label = input.ref === undefined ? undefined : labels.get(input.ref);
  const target =
    label === undefined
      ? (input.ref ?? input.selector)
      : `${label} (${input.ref ?? ""})`;
  // A single key is typed text; "Enter" or "Control+A" is a command.
  const key =
    input.kind === "press" && input.key !== undefined && input.key.length > 1
      ? input.key
      : undefined;
  return reportText(
    [input.kind, key, target].filter((part) => part !== undefined).join(" "),
  );
}

export function describeWait(input: WaitInput): string {
  return reportText(
    `wait for ${input.selector ?? input.loadState ?? "the page"}`,
  );
}
