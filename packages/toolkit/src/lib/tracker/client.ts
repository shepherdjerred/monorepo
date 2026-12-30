import {
  createTRPCClient,
  routerType,
  createTRPCUntypedClient,
  httpLink,
} from "@trpc/client";
import { z } from "zod";
import type { AppRouter } from "@shepherdjerred/tracker/contract";

export function trackerUrl(value: string): string {
  const url = new URL(value);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "Tracker URL must be an HTTP(S) base URL without credentials, query, or fragment",
    );
  return url.toString().replace(/\/$/u, "");
}

const MAX_BODY_SNIPPET_LENGTH = 160;

const SECRET_JSON_KEY =
  /^(?:authorization|cookie|set-cookie|session(?:[_-]?id)?)$|token|api[_-]?key|access[_-]?key|secret|password|passwd|credential|private[_-]?key/iu;

const QUOTED_SECRET_FIELD =
  /(["'](?:authorization|cookie|set-cookie|[\w.-]*(?:token|api[_-]?key|access[_-]?key|secret|password|passwd|credential|private[_-]?key)[\w.-]*|session(?:[_-]?id)?)["']\s*:\s*)(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[^\s,}\]]+)/giu;

function redactBodySecrets(text: string): string {
  return text
    .replaceAll(QUOTED_SECRET_FIELD, '$1"[REDACTED]"')
    .replaceAll(/\b(Bearer|Basic)\s+[^\s"',;<>]+/giu, "$1 [REDACTED]")
    .replaceAll(
      /\b(authorization|cookie|set-cookie)\s*:\s*[^\r\n"',;<>]+/giu,
      "$1: [REDACTED]",
    )
    .replaceAll(
      /\b(token|access_token|refresh_token|api[_-]?key|access[_-]?key|secret|password|passwd|credential|private[_-]?key|session(?:[_-]?id)?)\s*([=:])\s*[^\s&"',;<>]+/giu,
      "$1$2[REDACTED]",
    )
    .replaceAll(/\bop:\/\/[^\s"',;<>]+/giu, "op://[REDACTED]");
}

function redactJsonValue(value: unknown): unknown {
  if (typeof value === "string") return redactBodySecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactJsonValue(item));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      SECRET_JSON_KEY.test(key) ? "[REDACTED]" : redactJsonValue(entry),
    ]),
  );
}

function summarizeResponseBody(
  rawBody: string,
  contentType: string,
  parsedJson: boolean,
  parsedValue?: unknown,
): { classification: string; snippet: string } {
  const trimmed = rawBody.trim();
  if (trimmed.length === 0) {
    return { classification: "empty", snippet: "" };
  }
  const isHtml =
    contentType.toLowerCase().includes("text/html") ||
    /<(?:!doctype|html|head|body|title|h1|p|div)\b/iu.test(trimmed);
  const stripped = isHtml
    ? trimmed
        .replaceAll(
          /<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/giu,
          " ",
        )
        .replaceAll(/<[^>]+>/gu, " ")
    : parsedJson
      ? JSON.stringify(redactJsonValue(parsedValue))
      : trimmed;
  const singleLine = redactBodySecrets(stripped)
    .replaceAll(/\s+/gu, " ")
    .trim();
  const snippet =
    singleLine.length > MAX_BODY_SNIPPET_LENGTH
      ? `${singleLine.slice(0, MAX_BODY_SNIPPET_LENGTH - 3)}...`
      : singleLine;
  const classification = isHtml
    ? "html"
    : parsedJson
      ? "non-trpc-json"
      : "text";
  return { classification, snippet };
}

function isTrpcEnvelope(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return "result" in value
    ? typeof value.result === "object" && value.result !== null
    : "error" in value &&
        typeof value.error === "object" &&
        value.error !== null;
}

function buildInvalidTrpcResponseError(params: {
  status: number;
  contentType: string;
  method: string;
  rawBody: string;
  parsedJson?: boolean;
  parsedValue?: unknown;
}): Error {
  const normalizedType =
    params.contentType.replaceAll(/\s+/gu, " ").trim() || "unknown";
  const parsedJson = params.parsedJson ?? false;
  const { classification, snippet } = summarizeResponseBody(
    params.rawBody,
    normalizedType,
    parsedJson,
    params.parsedValue,
  );
  const bodyDetail =
    snippet.length === 0
      ? `body=${classification}`
      : `body=${classification} ${JSON.stringify(snippet)}`;
  const reason = parsedJson
    ? "Tracker tRPC response was not a valid tRPC envelope"
    : "Tracker tRPC response was not valid JSON";
  const mutationWarning =
    params.method.toUpperCase() === "POST"
      ? " Mutation completion is uncertain; verify state via read-back before retrying."
      : "";
  return new Error(
    `${reason} (HTTP ${String(params.status)}, content-type: ${normalizedType}, ${bodyDetail}).${mutationWarning}`,
  );
}

/**
 * Forward-compat for actor metadata: an older Tracker server rejects new
 * optional metadata keys with `unrecognized_keys`. Strip exactly the keys
 * the server named from every `actor.metadata` in the payload and retry
 * once, so a newer toolkit never breaks writes against an older server.
 */
const RecordSchema = z.record(z.string(), z.unknown());

function stripKeys(
  value: unknown,
  keys: Set<string>,
): { value: unknown; changed: boolean } {
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      const result = stripKeys(item, keys);
      changed ||= result.changed;
      return result.value;
    });
    return { value: items, changed };
  }
  const record = RecordSchema.safeParse(value);
  if (!record.success) return { value, changed: false };
  let changed = false;
  const entries = Object.entries(record.data).map(([key, item]) => {
    if (key === "metadata") {
      const meta = RecordSchema.safeParse(item);
      if (meta.success) {
        const kept = Object.entries(meta.data).filter(([k]) => !keys.has(k));
        changed ||= kept.length !== Object.keys(meta.data).length;
        return [key, Object.fromEntries(kept)] as const;
      }
    }
    const result = stripKeys(item, keys);
    changed ||= result.changed;
    return [key, result.value] as const;
  });
  return { value: Object.fromEntries(entries), changed };
}

export function stripRejectedMetadataKeys(
  bodyText: string,
  responseText: string,
): string | null {
  const text = responseText.replaceAll(String.raw`\"`, '"');
  const keysMatch = /"keys":\s*\[([^\]]+)\]/u.exec(text);
  if (keysMatch === null || !text.includes("unrecognized_keys")) return null;
  const rawKeys = keysMatch[1];
  if (rawKeys === undefined) return null;
  const keys = new Set(
    [...rawKeys.matchAll(/"([^"]+)"/gu)].flatMap((m) =>
      m[1] === undefined ? [] : [m[1]],
    ),
  );
  if (keys.size === 0) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    return null;
  }
  const { value, changed } = stripKeys(payload, keys);
  return changed ? JSON.stringify(value) : null;
}

function presentResponse(
  response: Response,
  method: string,
  cachedText?: string,
) {
  let bodyTextPromise: Promise<string> | undefined =
    cachedText === undefined ? undefined : Promise.resolve(cachedText);
  const readText = (): Promise<string> => {
    bodyTextPromise ??= response.text();
    return bodyTextPromise;
  };
  return {
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    json: async (): Promise<unknown> => {
      const rawBody = await readText();
      const contentType = response.headers.get("content-type") ?? "";
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        throw buildInvalidTrpcResponseError({
          status: response.status,
          contentType,
          method,
          rawBody,
        });
      }
      if (!isTrpcEnvelope(parsed)) {
        throw buildInvalidTrpcResponseError({
          status: response.status,
          contentType,
          method,
          rawBody,
          parsedJson: true,
          parsedValue: parsed,
        });
      }
      return parsed;
    },
    text: readText,
    body: null,
  };
}

function options(baseUrl: string, timeoutMs = 30_000) {
  return {
    links: [
      httpLink({
        url: `${trackerUrl(baseUrl)}/trpc`,
        fetch: async (url: string | URL, init) => {
          const method = init?.method ?? "GET";
          const send = async (body: RequestInit["body"]) =>
            fetch(url, {
              ...init,
              ...(body === undefined ? {} : { body }),
              signal: AbortSignal.timeout(timeoutMs),
            });
          const response = await send(init?.body ?? undefined);
          if (response.ok || typeof init?.body !== "string")
            return presentResponse(response, method);
          const rawText = await response.text().catch(() => "");
          const retryBody = stripRejectedMetadataKeys(init.body, rawText);
          return retryBody === null
            ? presentResponse(response, method, rawText)
            : presentResponse(await send(retryBody), method);
        },
      }),
    ],
  };
}

export function trackerClient(baseUrl: string, timeoutMs?: number) {
  return createTRPCClient({
    router: routerType<AppRouter>(),
    ...options(baseUrl, timeoutMs),
  });
}
export function trackerApi(baseUrl: string) {
  return createTRPCUntypedClient(options(baseUrl));
}
export type TrackerClient = ReturnType<typeof trackerClient>;
