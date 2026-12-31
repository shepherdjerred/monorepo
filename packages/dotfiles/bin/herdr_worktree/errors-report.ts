/**
 * Zero-dependency Errors reporter for chezmoi-deployed scheduled scripts in
 * ~/bin (which run outside the monorepo node_modules tree).
 *
 * Reports crashes and unexpected failures, skips usage errors, applies the
 * shared credential scrubbing contract, and never sends command-line arguments.
 */
import { randomUUID } from "node:crypto";

type EnvMap = Readonly<Record<string, string | undefined>>;

export type ScriptFetch = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly signal: AbortSignal;
  },
) => Promise<{ readonly ok: boolean }>;

const MASK = "[REDACTED]";
const MAX_LEN = 8192;

const SECRET_KEY_RE =
  /(?:^|[_-])(?:authorization|cookies?|dsn)$|(?:(?:api|access|private|secret)[_-]?key|secret|password|passwd|token|credentials?|signature)$/iu;
const QUERY_SECRET_RE = /^(?:sig|key|code|t)$/iu;

const TOKEN_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
  /(?:https?:\/\/)?(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/giu,
  /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-)[\w-]{10,}/gu,
  /\bsk-[\w-]{16,}/gu,
  /\bAKIA[0-9A-Z]{16}\b/gu,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/gu,
];

const USAGE_PATTERN =
  /^(?:Usage:|Unknown (?:command|subcommand|action|option|flag)\b|Use --|Expected a base64url\b)/iu;

export function isScriptSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

function findQuotedEnd(input: string, from: number, delimiter: string): number {
  let cursor = input.indexOf(delimiter, from);
  while (cursor !== -1) {
    let backslashes = 0;
    while (
      cursor - backslashes > from &&
      input[cursor - backslashes - 1] === "\\"
    ) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) return cursor + delimiter.length;
    cursor = input.indexOf(delimiter, cursor + 1);
  }
  const newline = input.indexOf("\n", from);
  return newline === -1 ? input.length : newline;
}

function shouldRedactField(field: {
  readonly key: string;
  readonly keyQuote: string;
  readonly sep: string;
  readonly isQuery: boolean;
  readonly quote: string;
}): boolean {
  if (/authorization$/iu.test(field.key)) return false;
  if (
    !isScriptSecretKey(field.key) &&
    !(field.isQuery && QUERY_SECRET_RE.test(field.key))
  ) {
    return false;
  }
  return !(
    field.quote === "" &&
    field.keyQuote === "" &&
    field.sep.includes(":") &&
    /^token$/iu.test(field.key)
  );
}

function measureValueEnd(
  input: string,
  valueStart: number,
  quote: string,
  isQuery: boolean,
): number {
  if (quote !== "") {
    return findQuotedEnd(input, valueStart + quote.length, quote);
  }
  const valRe = isQuery
    ? /[^\s"'&#]+/uy
    : /(?!(?:null|undefined|true|false)\b)[^\s"',}{[\]\\][^\s"',}]*/uy;
  valRe.lastIndex = valueStart;
  return valueStart + (valRe.exec(input)?.[0]?.length ?? 0);
}

function redactKeyValuePairs(input: string): string {
  const keyRe = /(?<![\w-])([\w-]+)((?:\\*["'])?)([ \t]{0,8}[:=][ \t]{0,8})/gu;
  const quoteRe = /\\*["']/uy;
  let result = "";
  let pos = 0;
  for (const m of input.matchAll(keyRe)) {
    const matchStart = m.index;
    const valueStart = matchStart + m[0].length;
    if (matchStart < pos) continue;
    const isQuery = /[?&]/u.test(input[matchStart - 1] ?? "");
    quoteRe.lastIndex = valueStart;
    const quote = quoteRe.exec(input)?.[0] ?? "";
    if (
      !shouldRedactField({
        key: m[1] ?? "",
        keyQuote: m[2] ?? "",
        sep: m[3] ?? "",
        isQuery,
        quote,
      })
    ) {
      continue;
    }
    const valueEnd = measureValueEnd(input, valueStart, quote, isQuery);
    if (valueEnd === valueStart) continue;
    result += `${input.slice(pos, valueStart)}${quote}${MASK}${quote}`;
    pos = valueEnd;
  }
  return result + input.slice(pos);
}

export function scrubScriptText(text: string): string {
  let out =
    text.length > MAX_LEN ? `${text.slice(0, MAX_LEN)}… [truncated]` : text;
  for (const pattern of TOKEN_PATTERNS) {
    out = out.replaceAll(pattern, MASK);
  }
  out = out
    .replaceAll(
      /\b((?:proxy-)?authorization(?:\\*["'])?\s*[:=]\s*(?:\\*["'])?)(?:((?:bearer|basic|token)\s+)[^\s"',}\\]+|(?!(?:bearer|basic|token)\s)[^\n\r"',}\\]+)/giu,
      (_m, name: string, scheme: string | undefined) =>
        `${name}${scheme ?? ""}${MASK}`,
    )
    .replaceAll(/\b((?:set-)?cookie["']?:)[^\n\r]+/giu, `$1 ${MASK}`)
    .replaceAll(/\bBearer [\w.\-+/=]+/gu, `Bearer ${MASK}`)
    .replaceAll(/:\/\/[^\s/@"'?#]+@/gu, `://${MASK}@`);
  return redactKeyValuePairs(out);
}

export function isScriptUsageError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code: unknown = Object.getOwnPropertyDescriptor(error, "code")?.value;
  if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS_")) {
    return true;
  }
  return USAGE_PATTERN.test(error.message.trim());
}

export function parseErrorsDsn(
  dsn: string | undefined,
): { readonly endpoint: string; readonly key: string } | null {
  const trimmed = dsn?.trim();
  if (trimmed === undefined || trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed);
    const key = url.username;
    const projectId = url.pathname.replaceAll(/^\/+|\/+$/gu, "");
    if (key.length === 0 || projectId.length === 0) return null;
    const base = `${url.protocol}//${url.host}`;
    return { endpoint: `${base}/api/${projectId}/envelope/`, key };
  } catch {
    return null;
  }
}

export async function reportScriptError(
  error: unknown,
  options: {
    readonly service: string;
    readonly operation: string;
    readonly env?: EnvMap | undefined;
    readonly fetchImpl?: ScriptFetch | undefined;
  },
): Promise<boolean> {
  if (isScriptUsageError(error)) return false;
  const env: EnvMap = options.env ?? Bun.env;
  const parsed = parseErrorsDsn(env["ERRORS_DSN"]);
  if (parsed === null) return false;
  const err = error instanceof Error ? error : new Error(String(error));
  const eventId = randomUUID().replaceAll("-", "");
  const payload = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    environment: env["ENVIRONMENT"] ?? "local",
    tags: {
      service: options.service,
      component: "script",
      operation: options.operation,
    },
    exception: {
      values: [
        {
          type: err.name || "Error",
          value: scrubScriptText(err.message),
        },
      ],
    },
  };
  const header = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
  });
  const itemHeader = JSON.stringify({ type: "event" });
  const body = `${header}\n${itemHeader}\n${JSON.stringify(payload)}\n`;
  try {
    const send: ScriptFetch = options.fetchImpl ?? fetch;
    const response = await send(parsed.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${parsed.key}`,
      },
      body,
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function runScriptWithErrorReporting<T>(
  options: {
    readonly service: string;
    readonly operation: string;
    readonly env?: EnvMap | undefined;
    readonly fetchImpl?: ScriptFetch | undefined;
  },
  run: () => Promise<T> | T,
): Promise<T> {
  try {
    return await run();
  } catch (error: unknown) {
    await reportScriptError(error, options);
    throw error;
  }
}
