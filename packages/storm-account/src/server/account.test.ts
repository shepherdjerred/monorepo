import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { createTRPCClient, routerType, httpLink } from "@trpc/client";
import {
  afterAll,
  beforeAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  ChangeBatch,
  LoginClaims,
  NoticeBatch,
  type Acknowledgement,
  type Snapshot,
} from "#account/contract.ts";
import {
  LOGIN_TTL_SECONDS,
  SESSION_TTL_SECONDS,
  sessionToken,
} from "./auth.ts";
import { ChangeQueue } from "./change-queue.ts";
import type { Identity } from "./identity.ts";
import { internalApp } from "./internal.ts";
import { publicApp } from "./public.ts";
import type { AccountRouter } from "./rpc.ts";
import { AccountStore } from "./store.ts";
import { noCodes } from "./test-world.ts";

const reported = vi.fn<(error: unknown) => void>();

const ORIGIN = "http://localhost:7424";
const INTERNAL = "fake-test-token-used-only-in-account-tests";
const HMAC_KEY = Buffer.alloc(32, 3);
const PLAYER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NONCE = "33333333-3333-4333-8333-333333333333";
const KEY = "chat.channel.global";
const TIME = 1_800_000_000;
const SNAPSHOT = {
  version: 1,
  playerName: "TestPlayer",
  settings: { [KEY]: { status: "available", value: true } },
} satisfies Snapshot;

/** A built client with only the page the server reads. */
const clientRoot = `${tmpdir()}/storm-account-client-${crypto.randomUUID()}`;
const builtPage = Bun.file(`${clientRoot}/index.html`);
beforeAll(async () => {
  await builtPage.write(
    '<link rel="stylesheet" crossorigin href="/assets/index-made_up.css">',
  );
});
afterAll(async () => builtPage.delete());

let clock: number;
let enabled: boolean;
let redesigned: boolean;
let connected: () => Promise<boolean>;
let store: AccountStore;
let publicServer: ReturnType<typeof publicApp>;
let internalServer: ReturnType<typeof internalApp>;

beforeEach(() => {
  clock = TIME;
  enabled = true;
  redesigned = false;
  connected = async () => false;
  reported.mockClear();
  store = new AccountStore(":memory:");
  const queue = new ChangeQueue(store);
  internalServer = internalApp(queue, INTERNAL, noCodes(store));
  publicServer = publicApp({
    queue,
    codes: noCodes(store),
    origin: ORIGIN,
    loginKey: HMAC_KEY,
    clientRoot,
    now: () => clock,
    enabled: async () => enabled,
    redesigned: async () => redesigned,
    connections: {
      enabled: () => connected(),
      discord: null,
      report: reported,
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  store.close();
});

function token(claims: Record<string, unknown> = {}): string {
  const payload = Buffer.from(
    JSON.stringify({
      version: 1,
      playerId: PLAYER,
      nonce: NONCE,
      issuedAt: TIME,
      expiresAt: TIME + LOGIN_TTL_SECONDS,
      ...claims,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", HMAC_KEY)
    .update(payload)
    .digest("base64url");
  return `${payload}.${signature}`;
}

function login(value: string) {
  return publicServer.request(`/login?t=${value}`);
}

function cookieFrom(response: Response): string {
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  if (cookie === undefined) throw new Error("Expected a session cookie");
  return cookie;
}

function browser(cookie = "", origin = ORIGIN) {
  return createTRPCClient({
    router: routerType<AccountRouter>(),
    links: [
      httpLink({
        url: `${ORIGIN}/api/trpc`,
        headers: { cookie, origin },
        fetch: async (input, init) =>
          publicServer.fetch(
            new Request(input, { ...init, signal: init?.signal ?? null }),
          ),
      }),
    ],
  });
}

function internal(path: string, method = "GET", body?: unknown) {
  return internalServer.request(path, {
    method,
    headers: {
      authorization: `Bearer ${INTERNAL}`,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const snapshotPath = `/internal/v1/players/${PLAYER}/settings`;
const changesPath = "/internal/v1/changes";
function ack(id: string, result: Acknowledgement) {
  return internal(`${changesPath}/${id}/ack`, "POST", result);
}

async function status(request: Response | Promise<Response>): Promise<number> {
  const response = await request;
  return response.status;
}

async function batch(request: Response | Promise<Response>) {
  const response = await request;
  return ChangeBatch.parse(await response.json()).changes;
}

describe("Storm Account snapshots", () => {
  test("lets a Bedrock player sync, sign in, and change a setting", async () => {
    const bedrock = "00000000-0000-0000-0009-01f64f65c7c3";
    expect(
      await status(
        internal(`/internal/v1/players/${bedrock}/settings`, "PUT", SNAPSHOT),
      ),
    ).toBe(204);
    const rpc = browser(cookieFrom(await login(token({ playerId: bedrock }))));
    const { id } = await rpc.change.mutate({
      playerId: bedrock,
      key: KEY,
      value: false,
    });
    expect(await batch(internal(changesPath))).toEqual([
      { id, playerId: bedrock, key: KEY, value: false },
    ]);
    expect(await status(ack(id, { status: "applied", value: false }))).toBe(
      204,
    );
  });

  test.each([
    ["not-a-player", SNAPSHOT, "player ID is not a UUID"],
    [PLAYER, undefined, "invalid field (body)"],
    [PLAYER, { ...SNAPSHOT, playerName: "" }, "invalid field playerName"],
    [
      PLAYER,
      { ...SNAPSHOT, settings: { "chat.missing": SNAPSHOT.settings[KEY] } },
      "unknown setting chat.missing",
    ],
    [
      PLAYER,
      {
        ...SNAPSHOT,
        settings: { [KEY]: { status: "available", value: "secret-value" } },
      },
      `unaccepted value for ${KEY}`,
    ],
  ])("says why it refuses a snapshot: %s %#", async (player, body, reason) => {
    const response = await internal(
      `/internal/v1/players/${player}/settings`,
      "PUT",
      body,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "invalid_snapshot",
      reason,
    });
  });
});

describe("requests that fail", () => {
  test.each(["/login", "/api/trpc/change"])(
    "a body that is too large for %s is refused, not reported",
    async (route) => {
      const body = "x".repeat(16 * 1024 + 1);
      const response = await publicServer.request(route, {
        method: "POST",
        headers: { origin: ORIGIN, "content-length": String(body.length) },
        body,
      });
      expect(response.status).toBe(413);
      expect(reported).not.toHaveBeenCalled();
    },
  );

  test("a failure of ours is still reported", async () => {
    const failure = new HTTPException(503);
    connected = () => Promise.reject(failure);
    const response = await publicServer.request("/api/trpc/session");
    expect(response.status).toBe(503);
    expect(reported).toHaveBeenCalledExactlyOnceWith(failure);
  });
});

describe("Storm Account login", () => {
  test("accepts the shared JVM token test vector with its published encoding", async () => {
    const vectorFile = new URL(
      "../../../the-storm/contracts/storm-account-login-vector.json",
      import.meta.url,
    );
    const loginVector = z
      .strictObject({
        keyBase64Url: z.string(),
        claims: LoginClaims,
        signingInput: z.string(),
        signature: z.string(),
      })
      .parse(await Bun.file(vectorFile).json());
    expect(loginVector.keyBase64Url).toBe(HMAC_KEY.toString("base64url"));
    const signed = `${loginVector.signingInput}.${loginVector.signature}`;
    expect(signed).toBe(token(loginVector.claims));
    const response = await login(signed);
    expect(response.headers.get("Location")).toBe("/settings");
    expect(await browser(cookieFrom(response)).session.query()).toMatchObject({
      playerId: PLAYER,
    });
  });

  test("issues exactly one host-scoped session for simultaneous uses of a link", async () => {
    const responses = await Promise.all([login(token()), login(token())]);
    const valid = responses.find((response) =>
      response.headers.has("Set-Cookie"),
    );
    if (valid === undefined) throw new Error("Expected one successful login");
    expect(
      responses.filter((response) => response.headers.has("Set-Cookie")),
    ).toHaveLength(1);
    expect(responses.map((response) => response.status)).toEqual([303, 303]);
    expect(valid.headers.get("Location")).toBe("/settings");
    expect(valid.headers.get("Cache-Control")).toBe("no-store");
    expect(valid.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(valid.headers.get("Set-Cookie")).toMatch(
      /__Host-storm-account=.*Max-Age=2592000.*Path=\/.*HttpOnly.*Secure.*SameSite=Lax/u,
    );
    expect(valid.headers.get("Set-Cookie")).not.toContain("Domain=");
    const rpc = browser(cookieFrom(valid));
    expect(await rpc.session.query()).toEqual({
      playerId: PLAYER,
      playerName: null,
    });
    clock += SESSION_TTL_SECONDS.minecraft;
    expect(await rpc.session.query()).toBeNull();
  });

  test("rejects forgery, overlong lifetime, future issuance, and expiry", async () => {
    const good = token();
    const mutated = good.endsWith("A") ? "B" : "A";
    for (const invalid of [
      good.slice(0, -1) + mutated,
      token({ expiresAt: TIME + LOGIN_TTL_SECONDS + 1 }),
      token({ issuedAt: TIME + 1 }),
      token({ expiresAt: TIME }),
    ]) {
      const response = await login(invalid);
      expect(response.headers.get("Location")).toBe("/settings?login=expired");
      expect(response.headers.has("Set-Cookie")).toBe(false);
    }
    const response = await login(good);
    expect(response.headers.has("Set-Cookie")).toBe(true);
  });

  test("checks the origin for edits and sign-out and checks the session identity for settings", async () => {
    const cookie = cookieFrom(await login(token()));
    expect(await status(internal(snapshotPath, "PUT", SNAPSHOT))).toBe(204);
    const rpc = browser(cookie);
    await expect(rpc.settings.query({ playerId: OTHER })).rejects.toMatchObject(
      { data: { code: "UNAUTHORIZED" } },
    );
    await expect(
      browser(cookie, "https://unrelated.test").change.mutate({
        playerId: PLAYER,
        key: KEY,
        value: false,
      }),
    ).rejects.toThrow();
    expect(store.pending()).toEqual([]);
    const logout = await publicServer.request("/logout", {
      method: "POST",
      headers: { cookie, origin: "https://unrelated.test" },
    });
    expect(logout.status).toBe(403);
    expect(await rpc.session.query()).toMatchObject({ playerId: PLAYER });
    const sameOriginLogout = await publicServer.request("/logout", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
    });
    expect(sameOriginLogout.status).toBe(303);
    expect(await rpc.session.query()).toBeNull();
  });
});

/** Someone signed in, and a fresh link for another player. */
async function signedInWithOtherLink() {
  for (const [id, playerName] of [
    [PLAYER, "MadeUpAlex"],
    [OTHER, "<b>MadeUpSam</b>"],
  ] as const)
    store.replaceSnapshot(id, { ...SNAPSHOT, playerName });
  const cookie = cookieFrom(await login(token()));
  const link = token({ playerId: OTHER, nonce: crypto.randomUUID() });
  return { cookie, link };
}

const open = (link: string, headers: Record<string, string>) =>
  publicServer.request(`/login?t=${link}`, { headers });

function agree(link: string, cookie: string, origin = ORIGIN) {
  return publicServer.request("/login", {
    method: "POST",
    headers: {
      cookie,
      origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ t: link }).toString(),
  });
}

describe("a sign-in link the person did not choose to open", () => {
  test.each(["image", "iframe", "empty", "script"])(
    "does nothing when a page loads it as %s, and still works after",
    async (destination) => {
      const { cookie, link } = await signedInWithOtherLink();
      const response = await open(link, {
        cookie,
        "sec-fetch-dest": destination,
      });
      expect(response.status).toBe(403);
      expect(response.headers.has("Set-Cookie")).toBe(false);
      expect(await browser(cookie).session.query()).toMatchObject({
        playerId: PLAYER,
      });
      const opened = await open(link, { "sec-fetch-dest": "document" });
      expect(opened.headers.get("Location")).toBe("/settings");
    },
  );

  test("asks before switching accounts, without using the link up", async () => {
    const { cookie, link } = await signedInWithOtherLink();
    const response = await open(link, { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.has("Set-Cookie")).toBe(false);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const page = await response.text();
    expect(page).toContain("Sign in as &lt;b&gt;MadeUpSam&lt;/b&gt;?");
    expect(page).toContain("MadeUpAlex");
    expect(page).not.toContain("<b>");
    expect(page).toContain('href="/assets/index-made_up.css"');
    // Analytics would send away the address, and the link in it still works.
    expect(page).not.toContain("<script");
    expect(await browser(cookie).session.query()).toMatchObject({
      playerId: PLAYER,
    });

    expect(await status(agree(link, cookie, "https://unrelated.test"))).toBe(
      403,
    );
    const agreed = await agree(link, cookie);
    expect(agreed.headers.get("Location")).toBe("/settings");
    expect(await browser(cookieFrom(agreed)).session.query()).toMatchObject({
      playerId: OTHER,
    });
    // The account it left is signed out, and the link is used up.
    expect(await browser(cookie).session.query()).toBeNull();
    const again = await agree(link, cookieFrom(agreed));
    expect(again.headers.get("Location")).toBe("/settings?login=expired");
  });

  test("treats an answer it cannot read as a missing link", async () => {
    const { cookie } = await signedInWithOtherLink();
    const response = await publicServer.request("/login", {
      method: "POST",
      headers: {
        cookie,
        origin: ORIGIN,
        "content-type": "multipart/form-data; boundary=made-up",
      },
      body: "not a form",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/settings?login=expired");
    expect(await browser(cookie).session.query()).toMatchObject({
      playerId: PLAYER,
    });
  });

  test("does not ask when there is nothing to switch", async () => {
    const { cookie } = await signedInWithOtherLink();
    const own = await open(token({ nonce: crypto.randomUUID() }), { cookie });
    expect(own.headers.get("Location")).toBe("/settings");
    // The first session was replaced, so its cookie is worth nothing now.
    const other = token({ playerId: OTHER, nonce: crypto.randomUUID() });
    const opened = await open(other, { cookie });
    expect(opened.headers.get("Location")).toBe("/settings");
    // Nor does a used link ask.
    const used = await open(other, { cookie: cookieFrom(own) });
    expect(used.headers.get("Location")).toBe("/settings?login=expired");
  });
});

describe("Storm Account sign-out", () => {
  test("serves the sign-out form with a policy that lets browsers name its origin", async () => {
    // Under "no-referrer" a browser posts the form with `Origin: null`.
    const page = await publicServer.request("/settings");
    expect(page.headers.get("Referrer-Policy")).toBe("same-origin");
  });

  test.each([["null"], [undefined], [`${ORIGIN}.unrelated.test`]])(
    "still refuses the origin %s",
    async (origin) => {
      const cookie = cookieFrom(await login(token()));
      const response = await publicServer.request("/logout", {
        method: "POST",
        headers: { cookie, ...(origin === undefined ? {} : { origin }) },
      });
      expect(response.status).toBe(403);
      expect(await browser(cookie).session.query()).toMatchObject({
        playerId: PLAYER,
      });
    },
  );
});

/** Gives one made-up player a Discord user, and so a notice. */
function connect(index: number): void {
  const proof = (identity: Identity) => ({
    nonce: crypto.randomUUID(),
    identity,
    issuedAt: TIME,
    expiresAt: TIME + 60,
  });
  const player = { kind: "minecraft", subject: crypto.randomUUID() } as const;
  const discord = {
    kind: "discord",
    subject: String(100_000_000_000_000_000n + BigInt(index)),
  } as const;
  const session = sessionToken();
  store.consume(proof(player), session, TIME);
  store.accounts.link(
    session,
    { own: proof(player), added: proof(discord) },
    TIME,
  );
}

describe("notices for the game", () => {
  const path = "/internal/v1/notices";

  test("page in order, stay until acknowledged, and need the token", async () => {
    for (let index = 0; index < 51; index++) connect(index);
    const read = async (after = "") => {
      const response = await internal(`${path}${after}`);
      return NoticeBatch.parse(await response.json()).notices;
    };
    const first = await read();
    expect(first).toHaveLength(50);
    const last = first.at(-1)?.id ?? "";
    expect(await read(`?after=${last}`)).toHaveLength(1);
    expect(await status(internal(`${path}/${last}/ack`, "POST"))).toBe(204);
    expect(await status(internal(`${path}/${last}/ack`, "POST"))).toBe(204);
    expect(await status(internal(`${path}?after=${last}`))).toBe(404);
    expect(await status(internal(`${path}?after=bad`))).toBe(400);
    expect(await read()).toHaveLength(50);
    expect(await status(internalServer.request(path))).toBe(401);
    expect(await status(publicServer.request(path))).toBe(404);
  });
});

describe("Storm Account synchronization", () => {
  test("pages past deferred edits while preserving order within each setting", async () => {
    store.replaceSnapshot(PLAYER, SNAPSHOT);
    const oldest = store.enqueue(PLAYER, { key: KEY, value: false });
    const successor = store.enqueue(PLAYER, { key: KEY, value: true });
    const others = Array.from({ length: 50 }, () => {
      const playerId = crypto.randomUUID();
      store.replaceSnapshot(playerId, SNAPSHOT);
      return store.enqueue(playerId, { key: KEY, value: false });
    });

    const firstPage = await batch(internal(changesPath));
    expect(firstPage.map((change) => change.id)).toEqual([
      oldest,
      ...others.slice(0, 49),
    ]);
    const cursor = firstPage.at(-1)?.id;
    if (cursor === undefined) throw new Error("Expected a cursor");

    expect(await status(ack(cursor, { status: "applied", value: false }))).toBe(
      204,
    );
    const nextPage = await batch(
      internal(`${changesPath}?wait=0&after=${cursor}`),
    );
    expect(nextPage.map((change) => change.id)).toEqual([others.at(-1)]);
    expect(await status(internal(`${changesPath}?after=bad`))).toBe(400);
    expect(
      await status(internal(`${changesPath}?after=${crypto.randomUUID()}`)),
    ).toBe(404);

    if (oldest === null) throw new Error("Expected the first queued edit");
    expect(await status(ack(oldest, { status: "applied", value: false }))).toBe(
      204,
    );
    const restarted = await batch(internal(changesPath));
    expect(restarted[0]?.id).toBe(successor);
  });

  test("keeps the listeners separate and validates the web catalog", async () => {
    expect(await status(publicServer.request(changesPath))).toBe(404);
    expect(await status(internalServer.request("/settings"))).toBe(404);
    expect(await status(internalServer.request(changesPath))).toBe(401);
    expect(await status(internal(`${changesPath}?wait=31`))).toBe(400);
    expect(
      await status(
        internal(snapshotPath, "PUT", {
          ...SNAPSHOT,
          settings: {
            "chat.focus": { status: "available", value: "global" },
          },
        }),
      ),
    ).toBe(400);
    expect(await status(internal(snapshotPath, "PUT", SNAPSHOT))).toBe(204);
    const rpc = browser(cookieFrom(await login(token())));
    const web = await rpc.settings.query({ playerId: PLAYER });
    expect(
      web.categories
        .flatMap((category) => category.settings)
        .every((setting) => setting.web),
    ).toBe(true);
    await expect(
      rpc.change.mutate({ playerId: PLAYER, key: KEY, value: "global" }),
    ).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await expect(
      rpc.change.mutate({
        playerId: PLAYER,
        key: "chat.channel.war",
        value: false,
      }),
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    enabled = false;
    expect(await status(publicServer.request("/settings"))).toBe(503);
    expect(await status(internal(changesPath))).toBe(200);
  });

  test("saves several settings at once, and one refusal keeps the others", async () => {
    expect(await status(internal(snapshotPath, "PUT", SNAPSHOT))).toBe(204);
    const rpc = browser(cookieFrom(await login(token())));
    const longPoll = internal(`${changesPath}?wait=2`);
    const [sent, unavailable, unknown] = await rpc.saveSettings.mutate({
      playerId: PLAYER,
      changes: [
        { key: KEY, value: false },
        { key: "chat.channel.war", value: false },
        { key: "chat.focus", value: "global" },
      ],
    });
    expect(sent).toMatchObject({ key: KEY, status: "sent" });
    expect(unavailable).toEqual({
      key: "chat.channel.war",
      status: "refused",
      reason: "This setting is unavailable. Check your settings in Minecraft.",
    });
    expect(unknown).toEqual({
      key: "chat.focus",
      status: "refused",
      reason: "Choose a valid value for this setting.",
    });
    const queued = await batch(longPoll);
    expect(queued.map(({ key, value }) => ({ key, value }))).toEqual([
      { key: KEY, value: false },
    ]);

    // Another player's settings, the same setting twice, and signed out.
    const changes = [{ key: KEY, value: true }];
    await expect(
      rpc.saveSettings.mutate({ playerId: OTHER, changes }),
    ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    await expect(
      rpc.saveSettings.mutate({
        playerId: PLAYER,
        changes: [...changes, ...changes],
      }),
    ).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await expect(
      browser("").saveSettings.mutate({ playerId: PLAYER, changes }),
    ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
  });

  test("saves nothing when saving breaks, and keeps the reason to itself", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const other = "chat.channel.war";
    store.replaceSnapshot(PLAYER, {
      ...SNAPSHOT,
      settings: {
        ...SNAPSHOT.settings,
        [other]: { status: "available", value: true },
      },
    });
    const rpc = browser(cookieFrom(await login(token())));
    const enqueue = store.enqueue.bind(store);
    const failure = new Error("disk I/O error in table changes");
    vi.spyOn(store, "enqueue").mockImplementation((player, change) => {
      if (change.key === other) throw failure;
      return enqueue(player, change);
    });
    await expect(
      rpc.saveSettings.mutate({
        playerId: PLAYER,
        changes: [
          { key: KEY, value: false },
          { key: other, value: false },
        ],
      }),
    ).rejects.toThrow("Something went wrong. Try again.");
    expect(store.pending()).toEqual([]);
    expect(reported.mock.calls).toEqual([[failure]]);
  });

  test("wakes a long poll and preserves a newer edit through older and duplicate acknowledgements", async () => {
    expect(await status(internal(snapshotPath, "PUT", SNAPSHOT))).toBe(204);
    const rpc = browser(cookieFrom(await login(token())));
    const view = () => rpc.settings.query({ playerId: PLAYER });
    const update = (value: boolean) =>
      rpc.change.mutate({ playerId: PLAYER, key: KEY, value });
    const longPoll = internal(`${changesPath}?wait=2`);
    const older = await update(false);
    expect(await batch(longPoll)).toEqual([
      { id: older.id, playerId: PLAYER, key: KEY, value: false },
    ]);
    const newer = await update(true);
    expect(newer.id).not.toBe(older.id);
    expect(await update(true)).toEqual(newer);
    const beforeAck = await batch(internal(changesPath));
    expect(beforeAck.map((change) => change.id)).toEqual([older.id]);
    const applied = { status: "applied", value: false } as const;
    expect(await status(ack(older.id, applied))).toBe(204);
    expect(await status(ack(older.id, applied))).toBe(204);
    expect(
      await status(
        ack(older.id, { status: "rejected", reason: "Already applied" }),
      ),
    ).toBe(409);
    const queued = await view();
    expect(queued.changes[KEY]).toEqual({
      id: newer.id,
      value: true,
      result: null,
    });
    expect(queued.settings[KEY]).toEqual({
      status: "available",
      value: false,
    });
    const afterAck = await batch(internal(changesPath));
    expect(afterAck.map((change) => change.id)).toEqual([newer.id]);
    const rejected = {
      status: "rejected",
      reason: "Waiting for the PvP cooldown.",
    } as const;
    expect(await status(ack(newer.id, rejected))).toBe(204);
    expect(await status(ack(newer.id, rejected))).toBe(204);
    expect(await status(ack(older.id, applied))).toBe(204);
    const settled = await view();
    expect(settled.changes[KEY]).toEqual({
      id: newer.id,
      value: true,
      result: rejected,
    });
    expect(settled.settings[KEY]).toEqual({
      status: "available",
      value: false,
    });
    expect(store.pending()).toEqual([]);
  });
});
