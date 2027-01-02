import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";

/**
 * A stand-in for the Storm account site: three OAuth2 endpoints and the two ends
 * of the forum pass. It runs beside the disposable forum and knows only made-up
 * accounts. `/fixture/*` lets a test choose who is signed in and read what happened.
 */
const origin = "http://127.0.0.1:18797";
const forum = "http://127.0.0.1:18796";
/** What the forum calls itself while the passkey cases run. */
const secureForum = "https://127.0.0.1:18796";
const secretOf = (name: string) => {
  const value = Bun.env[name];
  if (value === undefined || value === "") throw new Error(`Missing ${name}`);
  return value;
};
const clientSecret = secretOf("STORM_FORUM_ACCOUNT_CLIENT_SECRET");
const passKey = secretOf("STORM_FORUM_ACCOUNT_PASS_KEY");
const random = () => randomBytes(32).toString("base64url");

const PassSchema = z.object({
  iss: z.literal([forum, secureForum]),
  aud: z.literal(origin),
  purpose: z.literal("storm-account-login"),
  state: z.string(),
  nonce: z.string().min(32),
  sub: z.number().int().positive(),
  username: z.string().min(1).max(50),
  iat: z.number().int(),
  exp: z.number().int(),
});
const ReportSchema = PassSchema.omit({ state: true, username: true }).extend({
  purpose: z.literal("storm-account-forum-link"),
  sub: z.string(),
  forum_user_id: z.number().int().positive(),
});

const EndedSchema = PassSchema.omit({ state: true, username: true }).extend({
  purpose: z.literal("storm-account-forum-ended"),
  reason: z.enum([
    "banned",
    "password_changed",
    "disabled",
    "signed_out",
    "deleted",
  ]),
  through: z.number().int().positive(),
});

/** An account's `sub` stands for its forum link, so it changes when the link ends. */
type Account = { sub: string; username: string | null; member: number | null };
const accounts = new Map<string, Account>();
const accountNamed = (name: string) => {
  const existing = accounts.get(name);
  if (existing !== undefined) return existing;
  const created = {
    sub: name,
    username: name.replace(/^sub-/u, ""),
    member: null,
  };
  accounts.set(name, created);
  return created;
};
const SILENT = -1;
/** Answers, but without saying whose account it is. */
const BROKEN = -2;
/** Set by a test to make the next exchange or report fail. */
const failures = { grant: false, info: 0, report: 0, ended: 0 };
const codes = new Map<
  string,
  { account: string; redirect: string; expires: number }
>();
const tokens = new Map<string, { account: string; expires: number }>();
const nonces = new Set<string>();
const events: Record<string, unknown>[] = [];

const cookie = (request: Request, name: string) =>
  request.headers
    .get("cookie")
    ?.split("; ")
    .find((entry) => entry.startsWith(`${name}=`))
    ?.slice(name.length + 1);
const redirect = (location: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 302, headers: { location, ...headers } });
const refuse = (reason: string, status = 400) => {
  events.push({ refused: reason });
  return new Response(`Refused: ${reason}`, { status });
};

function authorize(request: Request, url: URL) {
  const query = url.searchParams;
  const target = query.get("redirect_uri") ?? "";
  events.push({ authorize: Object.fromEntries(query) });
  if (query.get("client_id") !== "storm-forum") return refuse("client");
  const callbacks = [forum, secureForum].map(
    (site) => `${site}/connected_account.php`,
  );
  if (!callbacks.includes(target)) return refuse("redirect");
  if (query.get("response_type") !== "code") return refuse("response type");
  const state = query.get("state") ?? "";
  if (state.length < 32) return refuse("state");
  const subject = cookie(request, "fixture_account");
  if (subject === undefined) {
    return new Response(
      '<h1>Made-up Storm account</h1><form action="/fixture/as"><input name="subject" value="sub-Member"><button>Sign in</button></form>',
      { headers: { "content-type": "text/html" } },
    );
  }
  const code = random();
  codes.set(code, {
    account: subject,
    redirect: target,
    expires: Date.now() + 60_000,
  });
  const back = new URL(target);
  back.searchParams.set("code", code);
  back.searchParams.set("state", state);
  return redirect(back.href);
}

async function exchange(request: Request) {
  const form = new URLSearchParams(await request.text());
  const code = form.get("code") ?? "";
  const grant = codes.get(code);
  codes.delete(code);
  events.push({ token: [...form.keys()] });
  if (form.get("client_secret") !== clientSecret)
    return refuse("client secret", 401);
  if (failures.grant) {
    failures.grant = false;
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  }
  if (
    grant === undefined ||
    form.get("client_id") !== "storm-forum" ||
    form.get("grant_type") !== "authorization_code" ||
    grant.expires < Date.now() ||
    grant.redirect !== form.get("redirect_uri")
  )
    return refuse("code");
  const token = random();
  tokens.set(token, {
    account: grant.account,
    expires: Date.now() + 60_000,
  });
  return Response.json({
    access_token: token,
    token_type: "Bearer",
    expires_in: 60,
  });
}

function userinfo(request: Request) {
  const [scheme, value = ""] = (
    request.headers.get("authorization") ?? ""
  ).split(" ");
  const grant = tokens.get(value);
  if (scheme !== "Bearer" || grant === undefined || grant.expires < Date.now())
    return refuse("token", 401);
  if (failures.info === BROKEN) return Response.json({ username: "Broken" });
  if (failures.info === SILENT) return Promise.race<Response>([]);
  if (failures.info !== 0) return refuse("as told", failures.info);
  const { sub, username, member } = accountNamed(grant.account);
  return Response.json({ sub, username, forum_user_id: member });
}

/** The signed claims, or undefined if they were not signed with the shared key. */
function claimsOf(signed: string): unknown {
  const [payload = "", signature = ""] = signed.split(".");
  const expected = createHmac("sha256", passKey)
    .update(payload)
    .digest("base64url");
  return signature === expected
    ? JSON.parse(Buffer.from(payload, "base64url").toString())
    : undefined;
}
const current = (claims: { iat: number; exp: number }) => {
  const now = Math.floor(Date.now() / 1000);
  return (
    claims.exp > now && claims.exp - claims.iat <= 60 && claims.iat <= now + 5
  );
};

async function receiveReport(request: Request) {
  const form = new URLSearchParams(await request.text());
  const report = ReportSchema.strict().safeParse(
    claimsOf(form.get("report") ?? ""),
  );
  if (
    !report.success ||
    !current(report.data) ||
    nonces.has(report.data.nonce)
  ) {
    return refuse("report");
  }
  nonces.add(report.data.nonce);
  const { sub, forum_user_id: member } = report.data;
  events.push({ report: { sub, member } });
  // Never answers, as when the site hangs.
  if (failures.report === SILENT) return Promise.race<Response>([]);
  if (failures.report !== 0) return refuse("as told", failures.report);
  const account = [...accounts.values()].find((entry) => entry.sub === sub);
  const taken = [...accounts.values()].some(
    (entry) => entry.sub !== sub && entry.member === member,
  );
  if (account === undefined || taken) return refuse("link", 409);
  if (account.member !== null && account.member !== member)
    return refuse("link", 409);
  account.member = member;
  return new Response(null, { status: 204 });
}

async function receiveEnded(request: Request) {
  const form = new URLSearchParams(await request.text());
  const message = EndedSchema.strict().safeParse(
    claimsOf(form.get("report") ?? ""),
  );
  if (!message.success || !current(message.data)) return refuse("ended");
  const { sub: member, reason, through, nonce } = message.data;
  if (through > message.data.iat) return refuse("ended too late");
  events.push({ ended: { member, reason, through, nonce } });
  if (failures.ended === SILENT) return Promise.race<Response>([]);
  return new Response(null, { status: failures.ended || 204 });
}

/** What the account site does when a member unlinks, moves or merges a forum link. */
function change(query: URLSearchParams) {
  const account = accountNamed(query.get("account") ?? "");
  if (query.has("unlink")) {
    account.sub = random();
    account.member = null;
  }
  const member = query.get("member");
  if (member !== null) account.member = Number(member);
  if (query.has("unnamed")) account.username = null;
  if (query.has("fail-grant")) failures.grant = true;
  failures.info = Number(query.get("fail-info") ?? 0);
  failures.report = Number(query.get("fail-report") ?? 0);
  failures.ended = Number(query.get("fail-ended") ?? 0);
  return Response.json(account);
}

function receivePass(request: Request, url: URL) {
  const signed = claimsOf(url.searchParams.get("pass") ?? "");
  if (signed === undefined) return refuse("signature");
  const claims = PassSchema.strict().parse(signed);
  if (!current(claims)) return refuse("expired");
  if (cookie(request, "login_state") !== claims.state)
    return refuse("other browser");
  if (nonces.has(claims.nonce)) return refuse("replay");
  nonces.add(claims.nonce);
  events.push({ signedIn: claims.username });
  return new Response(
    `Signed in as forum member ${String(claims.sub)}, ${claims.username}`,
  );
}

Bun.serve({
  hostname: "0.0.0.0",
  port: 18_797,
  async fetch(request) {
    const url = new URL(request.url);
    switch (`${request.method} ${url.pathname}`) {
      case "GET /oauth/authorize":
        return authorize(request, url);
      case "POST /oauth/token":
        return exchange(request);
      case "GET /oauth/userinfo":
        return userinfo(request);
      case "POST /oauth/forum-link":
        return receiveReport(request);
      case "POST /login/forum/ended":
        return receiveEnded(request);
      case "GET /login/forum": {
        const state = random();
        return redirect(`${forum}/storm-account-pass/?state=${state}`, {
          "set-cookie": `login_state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=300`,
        });
      }
      case "GET /login/forum/callback":
        return receivePass(request, url);
      case "GET /fixture/as":
        return redirect(`${forum}/login/`, {
          "set-cookie": `fixture_account=${url.searchParams.get("subject") ?? ""}; HttpOnly; SameSite=Lax; Path=/`,
        });
      case "GET /fixture/change":
        return change(url.searchParams);
      case "GET /fixture/events":
        return Response.json(events.splice(0));
      default:
        return new Response("Not found", { status: 404 });
    }
  },
});
