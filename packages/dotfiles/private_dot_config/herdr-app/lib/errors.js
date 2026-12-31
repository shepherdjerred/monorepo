// Small, dependency-free Errors reporting helper for Herdr mods.
// Implements the shared credential scrubbing contract, omits CLI arguments, and never throws.

const MASK = "[REDACTED]";
const MAX_LEN = 8192;

const SECRET_KEY_RE =
  /(?:^|[_-])(?:authorization|cookies?|dsn)$|(?:(?:api|access|private|secret)[_-]?key|secret|password|passwd|token|credentials?|signature)$/iu;
const QUERY_SECRET_RE = /^(?:sig|key|code|t)$/iu;

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
  /(?:https?:\/\/)?(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/giu,
  /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-)[\w-]{10,}/gu,
  /\bsk-[\w-]{16,}/gu,
  /\bAKIA[0-9A-Z]{16}\b/gu,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/gu,
];

export function isModSecretKey(key) {
  return SECRET_KEY_RE.test(String(key ?? ""));
}

function findQuotedEnd(input, from, delimiter) {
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

function shouldRedactField(field) {
  if (/authorization$/iu.test(field.key)) return false;
  if (
    !isModSecretKey(field.key) &&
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

function measureValueEnd(input, valueStart, quote, isQuery) {
  if (quote === "") {
    const valRe = isQuery
      ? /[^\s"'&#]+/uy
      : /(?!(?:null|undefined|true|false)\b)[^\s"',}{[\]\\][^\s"',}]*/uy;
    valRe.lastIndex = valueStart;
    return valueStart + (valRe.exec(input)?.[0]?.length ?? 0);
  }
  return findQuotedEnd(input, valueStart + quote.length, quote);
}

function redactKeyValuePairs(input) {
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

export function scrubModText(value) {
  let text = String(value ?? "");
  if (text.length > MAX_LEN) text = `${text.slice(0, MAX_LEN)}… [truncated]`;
  for (const pattern of SECRET_PATTERNS) {
    text = text.replaceAll(pattern, MASK);
  }
  text = text
    .replaceAll(
      /\b((?:proxy-)?authorization(?:\\*["'])?\s*[:=]\s*(?:\\*["'])?)(?:((?:bearer|basic|token)\s+)[^\s"',}\\]+|(?!(?:bearer|basic|token)\s)[^\n\r"',}\\]+)/giu,
      (_m, name, scheme) => `${name}${scheme ?? ""}${MASK}`,
    )
    .replaceAll(/\b((?:set-)?cookie["']?:)[^\n\r]+/giu, `$1 ${MASK}`)
    .replaceAll(/\bBearer [\w.\-+/=]+/gu, `Bearer ${MASK}`)
    .replaceAll(/:\/\/[^\s/@"'?#]+@/gu, `://${MASK}@`);
  return redactKeyValuePairs(text);
}

export function parseDsn(dsn) {
  if (typeof dsn !== "string" || dsn.trim().length === 0) return null;
  try {
    const url = new URL(dsn.trim());
    const key = url.username;
    const projectId = url.pathname.replaceAll(/^\/+|\/+$/gu, "");
    if (!key || !projectId) return null;
    return {
      endpoint: `${url.protocol}//${url.host}/api/${projectId}/envelope/`,
      key,
    };
  } catch {
    return null;
  }
}

function randomHex32() {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID().replaceAll("-", "");
  }
  let out = "";
  for (let i = 0; i < 32; i += 1) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

export function buildModEnvelope(modName, operation, error, options = {}) {
  const err = error instanceof Error ? error : new Error(String(error));
  const eventId = randomHex32();
  const payload = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    environment: options.environment ?? "local",
    tags: {
      service: "herdr-mod",
      component: "herdr-mod",
      mod: String(modName),
      operation: String(operation),
    },
    exception: {
      values: [
        {
          type: err.name || "Error",
          value: scrubModText(err.message),
        },
      ],
    },
  };
  const header = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
  });
  const itemHeader = JSON.stringify({ type: "event" });
  return `${header}\n${itemHeader}\n${JSON.stringify(payload)}\n`;
}

export async function reportModError(modName, operation, error, options = {}) {
  const dsn =
    options.dsn ??
    (typeof options.shared === "function"
      ? options.shared("errors.dsn")
      : null);
  const parsed = parseDsn(dsn);
  const send = options.fetchImpl ?? globalThis.fetch;
  if (parsed === null || typeof send !== "function") return false;
  try {
    const response = await send(parsed.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${parsed.key}`,
      },
      body: buildModEnvelope(modName, operation, error, options),
    });
    return Boolean(response?.ok);
  } catch {
    return false;
  }
}

export async function wrapModAction(modName, operation, fn, options = {}) {
  try {
    return await fn();
  } catch (error) {
    await reportModError(modName, operation, error, options);
    throw error;
  }
}
