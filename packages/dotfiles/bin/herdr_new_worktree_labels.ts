// Initiator, terminal label, request parsing, and JSON CLI outcome helpers for herdr-new-worktree.
import { fields } from "./herdr_worker_cli.ts";
import {
  optionalWorktreeChoice,
  optionalWorktreeRetryId,
  type WorktreeChoice,
} from "./herdr-worker-cli-args.ts";

export type Initiator = "human" | "machine";

export type WorktreeJsonOutcome =
  | {
      readonly ok: true;
      readonly terminal: string | null;
      readonly branch: string | null;
      readonly path: string | null;
      readonly title: string | null;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export function optionalInitiator(value: unknown): Initiator | undefined {
  if (value === undefined || value === null) return undefined;
  if (value !== "human" && value !== "machine")
    throw new TypeError('Request initiator must be "human" or "machine".');
  return value;
}

export function optionalLabels(
  value: unknown,
): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of fields(value, "Request labels")) {
    if (
      typeof v !== "string" ||
      v.trim() === "" ||
      k.trim() === "" ||
      k.includes("=")
    )
      throw new TypeError(
        "Request labels must map non-empty strings without '=' in keys.",
      );
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Terminal labels applied when launching a space or headless agent. */
export function terminalLabels(
  request: {
    readonly initiator?: Initiator;
    readonly labels?: Readonly<Record<string, string>>;
  },
  title: string | null,
  hasArgv: boolean,
): Record<string, string> {
  const labels: Record<string, string> = {};
  if (hasArgv && title !== null) {
    labels["agent.task"] = title;
  }
  if (request.initiator !== undefined) {
    labels["agent.initiator"] = request.initiator;
    labels["agent.origin"] = request.initiator;
  }
  if (request.labels !== undefined) {
    for (const [k, v] of Object.entries(request.labels)) {
      labels[k] = v;
    }
  }
  return labels;
}

/** Single-line JSON output emitted when `herdr-new-worktree` runs with `--json`. */
export function formatWorktreeJsonOutcome(event: {
  readonly ok: boolean;
  readonly terminal: string | null;
  readonly branch: string | null;
  readonly path: string | null;
  readonly title: string | null;
  readonly error: string | null;
}): string {
  const payload: WorktreeJsonOutcome = event.ok
    ? {
        ok: true,
        terminal: event.terminal,
        branch: event.branch,
        path: event.path,
        title: event.title,
      }
    : {
        ok: false,
        error: event.error ?? "unknown error",
      };
  return JSON.stringify(payload);
}

export function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`Request ${field} must be a non-empty string.`);
  return value;
}

export function nullableText(value: unknown, field: string): string | null {
  return value === null ? null : requireText(value, field);
}

export function requireStrings(value: unknown, field: string): string[] {
  if (!Array.isArray(value))
    throw new TypeError(`Request ${field} must be a string array.`);
  return value.map((item: unknown) => {
    if (typeof item !== "string")
      throw new TypeError(`Request ${field} must be a string array.`);
    return item;
  });
}

export function nullableStrings(
  value: unknown,
  field: string,
): string[] | null {
  return value === null || value === undefined
    ? null
    : requireStrings(value, field);
}

function optionalEnvMap(
  value: unknown,
  field: string,
): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of fields(value, `Request ${field}`)) {
    if (typeof v !== "string" || v.length === 0 || k.trim() === "")
      throw new TypeError(`Request ${field} must map non-empty strings.`);
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseMessage(
  r: Map<string, unknown>,
  branch: string | undefined,
  sendMessage: boolean,
): string {
  if (branch !== undefined && !sendMessage) return "";
  const message = requireText(r.get("message"), "message").trim();
  if (message === "")
    throw new TypeError("Request message must be a non-empty string.");
  return message;
}

function parseMessageFields(r: Map<string, unknown>): {
  readonly message: string;
  readonly branch?: string;
  readonly title?: string;
  readonly sendMessage: boolean;
  readonly tab: string | null;
} {
  const rawSend = r.get("sendMessage");
  if (rawSend !== undefined && typeof rawSend !== "boolean")
    throw new TypeError("Request sendMessage must be a boolean.");
  const rawBranch = r.get("branch");
  const branch =
    rawBranch === undefined ? undefined : requireText(rawBranch, "branch");
  const rawTitle = r.get("title");
  const title =
    rawTitle === undefined || rawTitle === null
      ? undefined
      : requireText(rawTitle, "title");
  const sendMessage = rawSend ?? branch === undefined;
  const message = parseMessage(r, branch, sendMessage);
  const tab =
    r.get("tab") === undefined ? null : nullableText(r.get("tab"), "tab");
  return {
    message,
    ...(branch === undefined ? {} : { branch }),
    ...(title === undefined ? {} : { title }),
    sendMessage,
    tab,
  };
}

export type ParsedWorktreeRequestOptions = {
  readonly message: string;
  readonly branch?: string;
  readonly title?: string;
  readonly sendMessage: boolean;
  readonly tab: string | null;
  readonly agentEnv?: Readonly<Record<string, string>>;
  readonly choice?: WorktreeChoice;
  readonly retryId?: string;
  readonly initiator?: Initiator;
  readonly labels?: Readonly<Record<string, string>>;
};

export function parseWorktreeRequestOptions(
  r: Map<string, unknown>,
): ParsedWorktreeRequestOptions {
  const messageFields = parseMessageFields(r);
  const agentEnv = optionalEnvMap(r.get("agentEnv"), "agentEnv");
  const choice = optionalWorktreeChoice(r.get("choice"));
  const retryId = optionalWorktreeRetryId(r.get("retryId"));
  const initiator = optionalInitiator(r.get("initiator"));
  const labels = optionalLabels(r.get("labels"));
  return {
    ...messageFields,
    ...(agentEnv === undefined ? {} : { agentEnv }),
    ...(choice === undefined ? {} : { choice }),
    ...(retryId === undefined ? {} : { retryId }),
    ...(initiator === undefined ? {} : { initiator }),
    ...(labels === undefined ? {} : { labels }),
  };
}
