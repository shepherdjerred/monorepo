import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrokerResponse } from "@shepherdjerred/iris-protocol/approvals";
import { z } from "zod";

export const MEDIA_TIMEOUT_MS = 10_000;
export const NOT_SIGNED_IN_MSG =
  "Not signed in to Media. Run `media auth start`, open the authorizationUrl in a browser to approve with Plex, then run `media auth poll`.";

export type MediaFetchFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type MediaCtx = {
  readonly baseUrl: string;
  readonly origin: string;
  readonly secretsDir: string;
  readonly sessionCookieName: string;
  readonly loginCookieName: string;
  readonly fetchFn: MediaFetchFn;
  readonly jsonMode: boolean;
};

export const StoredSessionSchema = z.object({
  sessionToken: z.string().min(1),
  csrfToken: z.string().min(1),
  displayName: z.string().optional(),
  role: z.string().optional(),
  savedAt: z.string(),
});
export type StoredSession = z.infer<typeof StoredSessionSchema>;

const StoredLoginSchema = z.object({
  id: z.string().min(1),
  browserToken: z.string().min(1),
  authorizationUrl: z.string().min(1),
  expiresAt: z.string().min(1),
});

const MeSchema = z.object({
  id: z.string().optional(),
  displayName: z.string(),
  role: z.string().optional(),
  restricted: z.boolean().optional(),
});

const PlexStartSchema = z.object({
  id: z.string().min(1),
  authorizationUrl: z.string().min(1),
  expiresAt: z.string().min(1),
});

const PlexPollSchema = z.object({
  status: z.enum(["pending", "authenticated"]),
  user: MeSchema.optional(),
  csrfToken: z.string().optional(),
});

const ApiErrorSchema = z.object({
  error: z
    .union([z.string(), z.object({ message: z.string().optional() })])
    .optional(),
  message: z.string().optional(),
});

export function formatMediaOut(
  jsonMode: boolean,
  data: unknown,
  text: string,
): string {
  return jsonMode ? `${JSON.stringify(data, null, 2)}\n` : `${text}\n`;
}

export function failBroker(msg: string): BrokerResponse {
  return { ok: false, exitCode: 1, stdout: "", stderr: `${msg}\n`, error: msg };
}

function parseJsonBody(text: string): unknown {
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function extractApiError(parsed: unknown, fallback: string): string {
  const err = ApiErrorSchema.safeParse(parsed);
  if (!err.success) return fallback;
  if (typeof err.data.error === "string") return err.data.error;
  return err.data.error?.message ?? err.data.message ?? fallback;
}

function readSetCookieList(headers: Headers): string[] {
  if (typeof headers.getSetCookie === "function") {
    const list = headers.getSetCookie();
    if (list.length > 0) return list;
  }
  const single = headers.get("set-cookie");
  if (single === null || single.trim() === "") return [];
  return single.split(/,(?=\s*[!#$%&'*+\-.^`|~\w]+=)/u);
}

function extractCookieValue(headers: Headers, name: string): string | null {
  const prefix = `${name}=`;
  for (const raw of readSetCookieList(headers)) {
    const pair = raw.split(";")[0]?.trim() ?? "";
    if (pair.startsWith(prefix)) {
      const value = pair.slice(prefix.length).trim();
      if (value !== "") return value;
    }
  }
  return null;
}

async function writeSecretJson(
  filePath: string,
  payload: unknown,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(filePath, 0o600);
}

export async function readSecretJson<T>(
  filePath: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function fetchAuthedJson<T>(input: {
  readonly ctx: MediaCtx;
  readonly session: StoredSession;
  readonly method: "GET" | "POST";
  readonly apiPath: string;
  readonly body?: Record<string, unknown>;
  readonly extraHeaders?: Record<string, string>;
  readonly schema: z.ZodType<T>;
}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    Cookie: `${input.ctx.sessionCookieName}=${input.session.sessionToken}`,
    ...input.extraHeaders,
  };
  let bodyStr: string | undefined;
  if (input.method === "POST") {
    headers["Origin"] = input.ctx.origin;
    headers["Content-Type"] = "application/json";
    headers["X-CSRF-Token"] = input.session.csrfToken;
    bodyStr = JSON.stringify(input.body ?? {});
  }
  const res = await input.ctx.fetchFn(`${input.ctx.baseUrl}${input.apiPath}`, {
    method: input.method,
    headers,
    ...(bodyStr === undefined ? {} : { body: bodyStr }),
    signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
  });
  const text = await res.text();
  if (res.status === 401) throw new Error(NOT_SIGNED_IN_MSG);
  const parsed = parseJsonBody(text);
  if (!res.ok) {
    const detail = extractApiError(
      parsed,
      text.trim() || `HTTP ${String(res.status)}`,
    );
    throw new Error(
      `Media ${input.apiPath} failed (HTTP ${String(res.status)}): ${detail}`,
    );
  }
  return input.schema.parse(parsed);
}

async function handleAuthStatus(ctx: MediaCtx): Promise<BrokerResponse> {
  const session = await readSecretJson(
    path.join(ctx.secretsDir, "media-session.json"),
    StoredSessionSchema,
  );
  if (session === null) return failBroker(NOT_SIGNED_IN_MSG);
  const me = await fetchAuthedJson({
    ctx,
    session,
    method: "GET",
    apiPath: "/api/v1/me",
    schema: MeSchema,
  });
  const roleSuffix = me.role === undefined ? "" : ` (${me.role})`;
  const stdout = formatMediaOut(
    ctx.jsonMode,
    { authenticated: true, user: me },
    `Signed in to Media as ${me.displayName}${roleSuffix}.`,
  );
  return { ok: true, exitCode: 0, stdout, stderr: "" };
}

async function handleAuthStart(ctx: MediaCtx): Promise<BrokerResponse> {
  const res = await ctx.fetchFn(`${ctx.baseUrl}/api/v1/auth/plex/start`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Origin: ctx.origin,
    },
    body: "{}",
    signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
  });
  const text = await res.text();
  const parsed = parseJsonBody(text);
  if (!res.ok) {
    const detail = extractApiError(parsed, text.trim() || "error");
    return failBroker(
      `Media Plex login start failed (HTTP ${String(res.status)}): ${detail}`,
    );
  }
  const data = PlexStartSchema.parse(parsed);
  const browserToken = extractCookieValue(res.headers, ctx.loginCookieName);
  if (browserToken === null) {
    return failBroker(
      `Media login response omitted required ${ctx.loginCookieName} cookie.`,
    );
  }
  await writeSecretJson(path.join(ctx.secretsDir, "media-login.json"), {
    ...data,
    browserToken,
  });
  const textOut = [
    `Plex sign-in started (login id: ${data.id}).`,
    `Open in browser: ${data.authorizationUrl}`,
    `Expires: ${data.expiresAt}`,
    "After approving, run: media auth poll",
  ].join("\n");
  return {
    ok: true,
    exitCode: 0,
    stdout: formatMediaOut(ctx.jsonMode, data, textOut),
    stderr: "",
  };
}

async function saveAuthenticatedSession(
  ctx: MediaCtx,
  res: Response,
  pollData: z.infer<typeof PlexPollSchema>,
  loginPath: string,
): Promise<BrokerResponse> {
  const sessionToken = extractCookieValue(res.headers, ctx.sessionCookieName);
  const csrfToken = pollData.csrfToken ?? "";
  if (sessionToken === null || csrfToken === "") {
    return failBroker(
      "Media sign-in response omitted session cookie or CSRF token.",
    );
  }
  await writeSecretJson(path.join(ctx.secretsDir, "media-session.json"), {
    sessionToken,
    csrfToken,
    ...(pollData.user?.displayName === undefined
      ? {}
      : { displayName: pollData.user.displayName }),
    ...(pollData.user?.role === undefined ? {} : { role: pollData.user.role }),
    savedAt: new Date().toISOString(),
  });
  await rm(loginPath, { force: true });
  const displayName = pollData.user?.displayName ?? "unknown";
  const safeJson = {
    status: "authenticated",
    user: pollData.user ?? { displayName },
  };
  return {
    ok: true,
    exitCode: 0,
    stdout: formatMediaOut(
      ctx.jsonMode,
      safeJson,
      `Signed in to Media as ${displayName}.`,
    ),
    stderr: "",
  };
}

async function handleAuthPoll(
  args: readonly string[],
  ctx: MediaCtx,
): Promise<BrokerResponse> {
  const loginPath = path.join(ctx.secretsDir, "media-login.json");
  const pending = await readSecretJson(loginPath, StoredLoginSchema);
  if (pending === null) {
    return failBroker(
      "No pending Media login found. Run `media auth start` first.",
    );
  }
  const loginId = args[0] ?? pending.id;
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/api/v1/auth/plex/poll/${encodeURIComponent(loginId)}`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Origin: ctx.origin,
        Cookie: `${ctx.loginCookieName}=${pending.browserToken}`,
      },
      body: "{}",
      signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
    },
  );
  const text = await res.text();
  if (res.status === 202) {
    const stdout = formatMediaOut(
      ctx.jsonMode,
      { status: "pending", id: loginId },
      `Plex sign-in still pending (id: ${loginId}). Approve in your browser, then run \`media auth poll\`.`,
    );
    return { ok: true, exitCode: 0, stdout, stderr: "" };
  }
  const parsed = parseJsonBody(text);
  if (!res.ok) {
    const detail = extractApiError(parsed, text.trim() || "error");
    return failBroker(
      `Media Plex poll failed (HTTP ${String(res.status)}): ${detail}`,
    );
  }
  return saveAuthenticatedSession(
    ctx,
    res,
    PlexPollSchema.parse(parsed),
    loginPath,
  );
}

export function handleMediaAuth(
  args: readonly string[],
  ctx: MediaCtx,
): Promise<BrokerResponse> {
  const authSub = args[0];
  if (authSub === "status") return handleAuthStatus(ctx);
  if (authSub === "start") return handleAuthStart(ctx);
  if (authSub === "poll") return handleAuthPoll(args.slice(1), ctx);
  return Promise.resolve(
    failBroker("Usage: media auth <status|start|poll [id]>"),
  );
}
