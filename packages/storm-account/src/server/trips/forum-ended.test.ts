import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { sessionToken } from "#account/server/auth.ts";
import { AccountStore } from "#account/server/store.ts";
import {
  Browser,
  CLIENT_SECRET,
  FORUM_ORIGIN,
  ORIGIN,
  World,
  signedByForum,
} from "#account/server/test-world.ts";
import { addForumEndedRoute } from "./forum-ended.ts";
import { Forum } from "./forum.ts";
// The forum's tests sign these claims and must get the same reports.
import data from "./forum-ended.vectors.json" with { type: "json" };

const vectors = z
  .object({
    key: z.string(),
    forumOrigin: z.string(),
    accountOrigin: z.string(),
    now: z.int(),
    cases: z.array(
      z.object({ name: z.string(), answer: z.int(), report: z.string() }),
    ),
    sessions: z.object({
      through: z.int(),
      began: z.array(z.object({ after: z.int(), ends: z.boolean() })),
      passes: z.array(z.object({ after: z.int(), refused: z.boolean() })),
    }),
  })
  .parse(data);

const MEMBER = 4242;
const PATH = "/login/forum/ended";
const EXPIRED = "/settings?login=expired";

function post(report?: string): RequestInit {
  return {
    method: "POST",
    body: new URLSearchParams(report === undefined ? {} : { report }),
  };
}

async function statusOf(response: Response | Promise<Response>) {
  const { status } = await response;
  return status;
}

describe("the messages both sides test against", () => {
  let store: AccountStore;
  let app: Hono;
  beforeEach(() => {
    store = new AccountStore(":memory:", vectors.now);
    app = new Hono();
    addForumEndedRoute(app, {
      forum: new Forum({
        passKey: vectors.key,
        origin: vectors.forumOrigin,
        accountOrigin: vectors.accountOrigin,
      }),
      store,
      enabled: () => Promise.resolve(true),
      now: () => vectors.now,
    });
  });
  afterEach(() => store.close());

  function session(subject: number, startedAt: number): string {
    const token = sessionToken();
    const proof = {
      nonce: crypto.randomUUID(),
      identity: { kind: "forum", subject: String(subject) } as const,
      issuedAt: startedAt,
      expiresAt: startedAt + 60,
    };
    expect(store.consume(proof, token, startedAt)).toBe(true);
    return token;
  }

  test.each(vectors.cases)("$name: $answer", async ({ answer, report }) => {
    const member = session(MEMBER, vectors.sessions.through - 30_000);
    const response = await app.request(PATH, post(report));
    expect(response.status).toBe(answer);
    expect(await response.text()).toBe(
      answer === 204 ? "" : '{"error":"invalid"}',
    );
    if (answer !== 204)
      expect(store.session(member, vectors.now)).not.toBeNull();
  });

  const [{ report: first } = { report: "" }] = vectors.cases;

  test.each(vectors.sessions.began)(
    "a session from $after seconds after it ends: $ends",
    async ({ after, ends }) => {
      const token = session(MEMBER, vectors.sessions.through + after);
      const stranger = session(99, vectors.sessions.through + after);
      for (const _ of [1, 2])
        expect(await statusOf(app.request(PATH, post(first)))).toBe(204);
      expect(store.session(token, vectors.now) === null).toBe(ends);
      expect(store.session(stranger, vectors.now)).not.toBeNull();
    },
  );

  test.each(vectors.sessions.passes)(
    "a pass from $after seconds after it is refused: $refused",
    async ({ after, refused }) => {
      await app.request(PATH, post(first));
      const issuedAt = vectors.sessions.through + after;
      const proof = {
        nonce: "made-up-nonce",
        identity: { kind: "forum", subject: String(MEMBER) } as const,
        issuedAt,
        expiresAt: issuedAt + 60,
      };
      expect(store.consume(proof, sessionToken(), vectors.now)).toBe(!refused);
    },
  );
});

describe("on the site", () => {
  let world: World;
  beforeEach(() => {
    world = new World();
  });
  afterEach(() => world.store.close());

  function report(changes: Record<string, unknown> = {}): string {
    return signedByForum({
      iss: FORUM_ORIGIN,
      aud: ORIGIN,
      nonce: crypto.randomUUID().replaceAll("-", ""),
      iat: world.clock,
      exp: world.clock + 60,
      purpose: "storm-account-forum-ended",
      sub: MEMBER,
      reason: "banned",
      through: world.clock,
      ...changes,
    });
  }
  const send = async (changes?: Record<string, unknown>) =>
    world.app.request(PATH, post(report(changes)));

  async function answer() {
    const response = await send();
    return [response.status, await response.text()];
  }

  async function forumUser(): Promise<Browser> {
    const browser = new Browser(world);
    expect(await browser.go(await browser.startForum(MEMBER))).toBe(
      "/settings",
    );
    return browser;
  }

  test.each(["banned", "deleted"])(
    "%s keeps the player signed in, with the forum user still connected",
    async (reason) => {
      const player = await world.forumPlayer(MEMBER);
      const member = await forumUser();
      const accountId = player.session()?.accountId ?? "";
      expect(member.session()?.accountId).toBe(accountId);
      const before = world.store.accounts.identities(accountId);
      const response = await send({ reason });
      expect(response.status).toBe(204);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(member.session()).toBeNull();
      expect(player.session()).not.toBeNull();
      expect(world.store.accounts.identities(accountId)).toEqual(before);
      expect(before.map(({ kind }) => kind).toSorted()).toEqual([
        "forum",
        "minecraft",
      ]);
    },
  );

  test("creates no account for an unknown forum user", async () => {
    expect(await statusOf(send({ sub: 777 }))).toBe(204);
    const identity = { kind: "forum", subject: "777" } as const;
    expect(world.store.accounts.ownerOf(identity)).toBeNull();
  });

  test("refuses a trip under way, and a late repeat leaves the next session", async () => {
    const browser = new Browser(world);
    const pass = await browser.startForum(MEMBER);
    const through = world.clock;
    expect(await statusOf(send({ through }))).toBe(204);
    expect(await browser.go(pass)).toBe(EXPIRED);
    world.clock += 60;
    const member = await forumUser();
    world.clock += 3600;
    expect(await statusOf(send({ through }))).toBe(204);
    expect(member.session()).not.toBeNull();
  });

  test("refuses a pass by the forum's clock when that is behind", async () => {
    const browser = new Browser(world);
    // Given before the ban, by a forum three seconds slow.
    const iat = world.clock - 3;
    const pass = await browser.startForum(MEMBER, { iat, exp: iat + 60 });
    expect(await statusOf(send({ through: iat }))).toBe(204);
    expect(await browser.go(pass)).toBe(EXPIRED);
  });

  test.each([
    ["password_changed", false],
    ["signed_out", true],
  ])("%s keeps a removal under way: %s", async (reason, kept) => {
    await world.forumPlayer(MEMBER);
    const browser = new Browser(world);
    const { url } = await browser.rpc().forum.startRemoval.mutate();
    await browser.go(browser.passFrom(url, MEMBER));
    expect(await statusOf(send({ reason }))).toBe(204);
    const view = await browser.rpc().forum.removal.query();
    expect(view !== null).toBe(kept);
  });

  test("does not exist while it is off or without the key, and nothing ends", async () => {
    const member = await forumUser();
    const missing = await world.app.request("/made-up", post(report()));
    const expected = [404, await missing.text()];
    world.forumFlag = false;
    expect(await answer()).toEqual(expected);
    world.forumFlag = true;
    world.flag = false;
    expect(await answer()).toEqual(expected);
    world.flag = true;
    world.app = world.build(CLIENT_SECRET, null);
    expect(await answer()).toEqual(expected);
    expect(await statusOf(world.app.request(PATH))).toBe(404);
    expect(member.session()).not.toBeNull();
    // It needs no secret for signing in to the forum.
    world.app = world.build(CLIENT_SECRET, "made-up-key", null);
    expect(await answer()).toEqual([400, '{"error":"invalid"}']);
  });

  test("limits each forum user, and only signed messages count", async () => {
    for (let index = 0; index < 40; index += 1)
      await world.app.request(
        PATH,
        post(`${report().slice(0, -43)}${"A".repeat(43)}`),
      );
    const answers: number[] = [];
    for (let index = 0; index < 31; index += 1)
      answers.push(await statusOf(send()));
    expect(answers.filter((status) => status === 204)).toHaveLength(30);
    expect(answers.at(-1)).toBe(429);
    expect(await statusOf(send({ sub: 777 }))).toBe(204);
    world.clock += 1;
    expect(await statusOf(send())).toBe(204);
  });

  test("a flood of sign-outs holds up no other reason", async () => {
    const statuses: number[] = [];
    for (let index = 0; index < 31; index += 1)
      statuses.push(await statusOf(send({ reason: "signed_out" })));
    expect(statuses.at(-1)).toBe(429);
    world.clock += 1;
    const member = await forumUser();
    for (const reason of ["banned", "password_changed", "disabled", "deleted"])
      expect(await statusOf(send({ reason }))).toBe(204);
    expect(member.session()).toBeNull();
  });

  test("refuses a body that is too large or not a form, and logs nothing", async () => {
    const logs = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockReturnValue(),
    );
    const large = await world.app.request(PATH, post("a".repeat(9000)));
    expect(large.status).toBe(413);
    for (const init of [
      post(),
      { method: "POST", body: "{}" },
      {
        method: "POST",
        body: "--",
        headers: { "content-type": "multipart/form-data; boundary=x" },
      },
    ])
      expect(await statusOf(world.app.request(PATH, init))).toBe(400);
    expect(await statusOf(send())).toBe(204);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
    expect(world.reported).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
