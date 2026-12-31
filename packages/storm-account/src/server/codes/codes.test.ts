import { tmpdir } from "node:os";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { z } from "zod";
import { CodeReply } from "#account/contract.ts";
import { MAX_CODES } from "./codes.ts";
import { GuessThrottle } from "#account/server/throttle.ts";
import {
  Browser,
  INTERNAL_TOKEN,
  ORIGIN,
  PLAYER,
  TIME,
  World,
} from "#account/server/test-world.ts";

const OTHER = "22222222-2222-4222-8222-222222222222";
const WRONG = "333-333-333";

const clientRoot = `${tmpdir()}/storm-account-codes-${crypto.randomUUID()}`;
const builtPage = Bun.file(`${clientRoot}/index.html`);

let world: World;
beforeAll(async () => {
  await Bun.write(
    builtPage,
    '<!doctype html><link rel="stylesheet" crossorigin href="/assets/a.css">',
  );
});
afterAll(async () => builtPage.delete());
beforeEach(() => {
  world = new World(clientRoot);
  for (const [id, playerName] of [
    [PLAYER, "TestPlayer"],
    [OTHER, "OtherPlayer"],
  ] as const)
    world.store.replaceSnapshot(id, { version: 1, playerName, settings: {} });
});
afterEach(() => {
  vi.restoreAllMocks();
  world.store.close();
});

async function statusOf(response: Response | Promise<Response>) {
  const { status } = await response;
  return status;
}

async function locationOf(response: Promise<Response>) {
  const { headers } = await response;
  return headers.get("Location");
}

async function textOf(answer: Promise<Response>) {
  const response = await answer;
  return response.text();
}

type Path = "/login" | "/connect";

const fiveMinutes = (path: Path, player = PLAYER) =>
  world.link(path, player, { expiresAt: world.clock + 300 });

function tokenIn(link: string): string {
  return new URL(link, ORIGIN).searchParams.get("t") ?? "";
}

async function request(link: string, extra: Record<string, unknown> = {}) {
  return world.game.request("/internal/v1/codes", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${INTERNAL_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ link: tokenIn(link), ...extra }),
  });
}

async function replyTo(link: string) {
  const response = await request(link);
  expect(response.status).toBe(200);
  return CodeReply.parse(await response.json());
}

async function codeFor(path: Path, player = PLAYER): Promise<string> {
  const { code } = await replyTo(fiveMinutes(path, player));
  return code;
}

async function drop() {
  const response = await world.game.request("/internal/v1/codes", {
    method: "DELETE",
    headers: { Authorization: `Bearer ${INTERNAL_TOKEN}` },
  });
  expect(response.status).toBe(204);
}

async function type(
  browser: Browser,
  code: string,
  path: "/code" | "/connect/code" = "/code",
  origin = ORIGIN,
) {
  return browser.send(path, {
    method: "POST",
    headers: { origin },
    body: new URLSearchParams({ code }),
  });
}

async function confirm(browser: Browser, origin = ORIGIN) {
  return browser.send("/code/confirm", { method: "POST", headers: { origin } });
}

/** Sends a request whose body arrives in pieces. */
function streamed(
  send: (body: ReadableStream) => Response | Promise<Response>,
) {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  return {
    answer: send(readable),
    write: async (text: string) => writer.write(new TextEncoder().encode(text)),
    finish: async () => writer.close(),
  };
}

const playerNumber = (index: number) =>
  `${index.toString().padStart(8, "0")}-1111-4111-8111-111111111111`;

/** A browser that signed in from the game and began to link something. */
async function linking(player = PLAYER): Promise<Browser> {
  const browser = new Browser(world);
  await browser.go(world.link("/login", player));
  await browser.rpc().connections.startLink.mutate({ kind: "discord" });
  return browser;
}

/** Sends tries from many networks until everyone is slowed down. */
function flood() {
  for (let index = 0; index < 60; index++)
    world.codes.use("sign-in", WRONG, [`198.51.100.${index.toString()}`]);
}

/** A browser that connected Discord, and what its player asked for before. */
async function withCodes() {
  const owner = await linking();
  await owner.go(world.link("/connect"));
  await owner.go(await owner.startProof());
  const { connections } = owner.rpc();
  const view = await connections.pending.query();
  await connections.confirm.mutate({ previewId: view?.preview?.id ?? "" });
  world.clock += 1;
  const signIn = await codeFor("/login");
  const connect = await codeFor("/connect");
  return { owner, signIn, connect };
}

describe("signing in with a code", () => {
  test("a code signs its player in after they say yes", async () => {
    const browser = new Browser(world);
    const asked = await type(browser, await codeFor("/login"));
    expect(asked.status).toBe(200);
    expect(browser.session()).toBeNull();

    const done = await confirm(browser);
    expect(done.headers.get("Location")).toBe("/settings");
    expect(browser.session()?.source.subject).toBe(PLAYER);
  });

  test("lower case, spaces and missing dashes are accepted", async () => {
    const code = await codeFor("/login");
    const typed = ` ${code.toLowerCase().replaceAll("-", " ")} `;
    expect(await statusOf(type(new Browser(world), typed))).toBe(200);
  });

  test("it always asks 'Sign in as X?', even of someone signed out", async () => {
    const browser = new Browser(world);
    const code = await codeFor("/login");
    const page = await textOf(type(browser, code));
    expect(page).toContain("Sign in as TestPlayer?");
    expect(page).not.toContain("You are signed in");
    expect(page).not.toContain(code);
    expect(page).not.toContain("<script");
  });

  test("the question names both players to someone signed in", async () => {
    const browser = new Browser(world);
    await browser.go(world.link("/login", OTHER));
    const asked = await type(browser, await codeFor("/login"));
    const page = await asked.text();
    expect(page).toContain("You are signed in as OtherPlayer.");
    expect(page).toContain("Sign in as TestPlayer?");
    expect(browser.session()?.source.subject).toBe(OTHER);
    await confirm(browser);
    expect(browser.session()?.source.subject).toBe(PLAYER);
  });

  test("only the browser that typed the code can say yes, and only once", async () => {
    const browser = new Browser(world);
    await type(browser, await codeFor("/login"));
    const stranger = new Browser(world);
    expect(await locationOf(confirm(stranger))).toBe("/settings?login=expired");
    const twin = browser.copy();
    await confirm(browser);
    expect(await locationOf(confirm(twin))).toBe("/settings?login=expired");
    expect(twin.session()).toBeNull();
  });

  test("'Do not sign in' cancels the code, so the same browser cannot say yes later", async () => {
    const browser = new Browser(world);
    const asked = await type(browser, await codeFor("/login"));
    expect(await asked.text()).toContain('method="post" action="/code/cancel"');
    const twin = browser.copy();
    const cancel = (origin: string) =>
      browser.send("/code/cancel", { method: "POST", headers: { origin } });
    expect(await statusOf(cancel("https://evil.example.com"))).toBe(403);
    expect(await locationOf(cancel(ORIGIN))).toBe("/settings");
    expect(browser.cookies.has("__Host-storm-code")).toBe(false);
    for (const later of [browser, twin]) {
      await confirm(later);
      expect(later.session()).toBeNull();
    }
  });

  test("the question expires with the code", async () => {
    const browser = new Browser(world);
    const code = await codeFor("/login");
    world.clock += 299;
    await type(browser, code);
    world.clock += 1;
    await confirm(browser);
    expect(browser.session()).toBeNull();
  });
});

describe("connecting with a code", () => {
  test("the preview names the player whose code was typed", async () => {
    const browser = await linking();
    const typed = await type(
      browser,
      await codeFor("/connect"),
      "/connect/code",
    );
    expect(typed.status).toBe(303);
    await browser.go(await browser.startProof());
    const pending = await browser.rpc().connections.pending.query();
    expect(pending?.preview).toMatchObject({
      outcome: "link",
      yours: [{ kind: "minecraft", name: "TestPlayer" }],
      theirs: [{ kind: "discord", name: "made_up" }],
    });
    // It proved a player. It did not sign anyone in.
    expect(browser.session()?.source.subject).toBe(PLAYER);
  });

  test("with no change started, a connect code is refused without a check or a hint", async () => {
    const code = await codeFor("/connect");
    const browser = new Browser(world);
    const use = vi.spyOn(world.codes, "use");
    const answers = [];
    for (const typed of [code, WRONG]) {
      const response = await type(browser, typed, "/connect/code");
      answers.push([
        response.status,
        response.headers.get("Location"),
        await response.text(),
      ]);
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]?.[1]).toContain("/settings?connect=");
    expect(use).not.toHaveBeenCalled();

    const ready = await linking();
    expect(await statusOf(type(ready, code, "/connect/code"))).toBe(303);
  });

  test("with connecting off the routes look missing, and sign-in codes still work", async () => {
    world.flag = false;
    const browser = new Browser(world);
    const missing = await browser.send("/no-such-page");
    expect(await statusOf(browser.send("/connect/code"))).toBe(missing.status);
    for (const origin of [ORIGIN, "https://evil.example.com"])
      expect(
        await statusOf(type(browser, WRONG, "/connect/code", origin)),
      ).toBe(404);
    expect(await statusOf(request(fiveMinutes("/connect")))).toBe(409);
    expect(await statusOf(type(browser, await codeFor("/login")))).toBe(200);
  });
});

describe("signing out everywhere", () => {
  test("from Minecraft cancels the player's codes", async () => {
    const { owner, signIn, connect } = await withCodes();
    const signedOut = await owner.rpc().connections.signOutEverywhere.mutate();
    expect(signedOut.status).toBe("everywhere");
    world.clock += 1;
    expect(await statusOf(type(new Browser(world), signIn))).toBe(400);
    const back = new Browser(world);
    await back.go(world.link("/login"));
    await back.rpc().connections.startUnlink.mutate({ kind: "discord" });
    expect(await statusOf(type(back, connect, "/connect/code"))).toBe(400);
  });

  test("from Minecraft cancels an open 'Sign in as X?'", async () => {
    const { owner, signIn } = await withCodes();
    const asked = new Browser(world);
    expect(await statusOf(type(asked, signIn))).toBe(200);
    await owner.rpc().connections.signOutEverywhere.mutate();
    await confirm(asked);
    expect(asked.session()).toBeNull();
  });

  test("from Discord leaves the player's codes alone", async () => {
    const { owner, signIn, connect } = await withCodes();
    const intruder = new Browser(world);
    await intruder.go(await intruder.startSignIn());
    await owner.rpc().connections.startUnlink.mutate({ kind: "discord" });
    world.clock += 1;
    const signedOut = await intruder
      .rpc()
      .connections.signOutEverywhere.mutate();
    expect(signedOut.status).toBe("all-but-minecraft");
    const typed = type(owner, connect, "/connect/code");
    expect(await locationOf(typed)).toBe("/settings?connect=confirm");
    expect(await statusOf(type(new Browser(world), signIn))).toBe(200);
  });
});

describe("guessing", () => {
  test("a limited network is refused before its code is looked at, even a right one", async () => {
    const code = await codeFor("/login");
    const guesser = new Browser(world);
    for (let index = 0; index < 10; index++)
      expect(await statusOf(type(guesser, WRONG))).toBe(400);
    const refused = await type(guesser, code);
    expect(refused.status).toBe(429);
    // It was not used up, so it works from a network that is not limited.
    expect(await statusOf(type(new Browser(world), code))).toBe(200);
  });

  test("a code works from a network that is not limited while everyone is slowed down", async () => {
    const code = await codeFor("/login");
    flood();
    expect(await statusOf(type(new Browser(world), code))).toBe(200);
  });

  test("while slowed down, a network gets three tries in five minutes", async () => {
    flood();
    const browser = new Browser(world);
    const statuses = [];
    for (let index = 0; index < 4; index++)
      statuses.push(await statusOf(type(browser, WRONG)));
    expect(statuses).toEqual([400, 400, 400, 429]);
  });

  test("the slow-down ends by itself within seconds, however long the flood was", () => {
    const guesses = new GuessThrottle();
    let network = 0;
    const flooding = (now: number, tries: number) => {
      for (let index = 0; index < tries; index++)
        guesses.take([`n${(network++).toString()}`], now);
    };
    for (let second = 0; second < 60; second++) flooding(TIME + second, 200);
    const now = TIME + 60;
    const tries = () =>
      Array.from({ length: 4 }, () => guesses.take(["home"], now + 6));
    expect(tries()).toEqual([true, true, true, true]);
  });

  test("the guess limits remember a bounded number of networks", () => {
    const guesses = new GuessThrottle();
    for (let index = 0; index < 12_000; index++)
      guesses.take([`n${index.toString()}`], TIME);
    expect(guesses.size).toBeLessThanOrEqual(10_000);
  });

  test("wrong, expired, used and wrong-kind codes get one answer, and all count", async () => {
    const used = await codeFor("/login");
    expect(await statusOf(type(new Browser(world), used))).toBe(200);
    const connect = await codeFor("/connect");
    const expired = await codeFor("/login", OTHER);
    world.clock += 300;
    const later = await codeFor("/connect");

    const browser = new Browser(world);
    const answers = new Set<string>();
    const tries = [
      WRONG,
      expired,
      used,
      connect,
      later,
      "",
      "?",
      "x".repeat(99),
    ];
    for (const typed of tries) {
      const response = await type(browser, typed);
      answers.add(`${response.status.toString()} ${await response.text()}`);
    }
    expect(answers.size).toBe(1);
    expect([...answers][0]).toMatch(/^400 /u);
    for (let index = tries.length; index < 10; index++)
      await type(browser, WRONG);
    expect(await statusOf(type(browser, WRONG))).toBe(429);
  });

  test("right codes count as tries too", async () => {
    const browser = new Browser(world);
    for (let index = 0; index < 10; index++) {
      const player = `${index.toString().repeat(8)}-1111-4111-8111-111111111111`;
      expect(
        await statusOf(type(browser, await codeFor("/login", player))),
      ).toBe(200);
    }
    expect(await statusOf(type(browser, WRONG))).toBe(429);
  });
});

describe("a code is used once", () => {
  test("two tries at the same moment cannot share a code", async () => {
    const code = await codeFor("/login");
    const statuses = await Promise.all(
      [new Browser(world), new Browser(world)].map(
        async (browser) => await statusOf(type(browser, code)),
      ),
    );
    expect(statuses.toSorted((a, b) => a - b)).toEqual([200, 400]);
  });

  test("its use is in the database before anything acts on it", async () => {
    const link = fiveMinutes("/login");
    const { code } = await replyTo(link);
    const browser = new Browser(world);
    await type(browser, code);
    // Nobody has said yes yet, and the link is already spent.
    const other = new Browser(world);
    expect(await other.go(link)).toBe("/settings?login=expired");
  });

  test("the link and its code share one nonce", async () => {
    const link = fiveMinutes("/login");
    const { code } = await replyTo(link);
    expect(await new Browser(world).go(link)).toBe("/settings");
    expect(await statusOf(type(new Browser(world), code))).toBe(400);
  });
});

describe("asking for a code", () => {
  test("a code expires with its link, which may last five minutes at most", async () => {
    const reply = await replyTo(fiveMinutes("/login"));
    expect(reply.expiresAt).toBe(TIME + 300);
    expect(reply.code).toMatch(/^.{3}-.{3}-.{3}$/u);
    const long = world.link("/login", PLAYER, { expiresAt: TIME + 301 });
    expect(await statusOf(request(long))).toBe(400);
  });

  test("the player and kind come from the signed link, never from other fields", async () => {
    const link = fiveMinutes("/login");
    for (const extra of [{ playerId: OTHER }, { kind: "connect" }])
      expect(await statusOf(request(link, extra))).toBe(400);
    const forged = `${link.slice(0, -4)}AAAA`;
    expect(await statusOf(request(forged))).toBe(400);
  });

  test("a new code cancels that player's older one of the same kind, and its question", async () => {
    const older = await codeFor("/login");
    const connect = await codeFor("/connect");
    const other = await codeFor("/login", OTHER);
    const newer = await codeFor("/login");
    expect(await statusOf(type(new Browser(world), older))).toBe(400);
    const asked = new Browser(world);
    expect(await statusOf(type(asked, newer))).toBe(200);
    await codeFor("/login");
    await confirm(asked);
    expect(asked.session()).toBeNull();

    expect(await statusOf(type(new Browser(world), other))).toBe(200);
    expect(
      await statusOf(type(await linking(OTHER), connect, "/connect/code")),
    ).toBe(303);
  });

  test("when one kind is full new codes are refused, nobody's code is pushed out, and the other kind has room", async () => {
    const codes: string[] = [];
    for (let index = 0; index < MAX_CODES; index++)
      await codeFor("/connect", playerNumber(index));
    for (let index = 0; index < MAX_CODES; index++)
      codes.push(await codeFor("/login", playerNumber(index)));
    for (const path of ["/login", "/connect"] as const) {
      const refused = await request(fiveMinutes(path, OTHER));
      expect(refused.status).toBe(503);
      expect(await refused.json()).toEqual({ error: "codes_full" });
    }
    expect(await statusOf(type(new Browser(world), codes[0] ?? ""))).toBe(200);
    // That made room for one sign-in code, and for no connect code.
    await codeFor("/login", OTHER);
    expect(await statusOf(request(fiveMinutes("/connect", OTHER)))).toBe(503);
    world.clock += 300;
    await codeFor("/connect", OTHER);
  });

  test("a player can ask five times at once, then once every 30 seconds", async () => {
    for (let index = 0; index < 5; index++) await codeFor("/login");
    expect(await statusOf(request(fiveMinutes("/login")))).toBe(429);
    await codeFor("/login", OTHER);
    world.clock += 30;
    await codeFor("/login");
  });

  test("codes come from the secure random source, and every character can appear", async () => {
    const weak = vi.spyOn(Math, "random");
    const seen = new Set<string>();
    for (let index = 0; index < 100; index++) {
      world.clock += 30;
      for (const character of await codeFor("/login")) seen.add(character);
    }
    seen.delete("-");
    expect([...seen].toSorted().join("")).toBe("34679CDFHJKMNPQRTVWXY");
    expect(weak).not.toHaveBeenCalled();
  });

  test("only the game can ask for codes or drop them", async () => {
    for (const method of ["POST", "DELETE"]) {
      const response = await world.game.request("/internal/v1/codes", {
        method,
      });
      expect(response.status).toBe(401);
      expect(
        await statusOf(world.app.request("/internal/v1/codes", { method })),
      ).toBe(404);
    }
  });
});

describe("turning codes off", () => {
  test("the service's flags are read when a code is used", async () => {
    const signIn = await codeFor("/login");
    const connect = await codeFor("/connect");
    const browser = await linking();
    world.flag = false;
    expect(await statusOf(type(browser, connect, "/connect/code"))).toBe(404);
    world.site = false;
    expect(await statusOf(type(new Browser(world), signIn))).toBe(503);
    expect(await statusOf(request(fiveMinutes("/login")))).toBe(409);
  });

  test("connecting turned off while a connect code's form arrives refuses it unused", async () => {
    const browser = await linking();
    const code = await codeFor("/connect");
    const { answer, write, finish } = streamed(async (body) =>
      browser.send("/connect/code", {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      }),
    );
    await write("code=");
    world.flag = false;
    await write(code);
    await finish();
    expect(await statusOf(answer)).toBe(404);
    world.flag = true;
    expect(await statusOf(type(browser, code, "/connect/code"))).toBe(303);
  });

  test("a request still reading its flag when the game drops every code gets none", async () => {
    const reading = Promise.withResolvers<true>();
    const asked = Promise.withResolvers<true>();
    world.readFlag = () => {
      asked.resolve(true);
      return reading.promise;
    };
    const waiting = request(fiveMinutes("/connect"));
    await asked.promise;
    await drop();
    reading.resolve(true);
    expect(await statusOf(waiting)).toBe(409);
    await codeFor("/connect");
  });

  test("a request whose body is still arriving when the game drops every code gets none", async () => {
    const { answer, write, finish } = streamed((body) =>
      world.game.request("/internal/v1/codes", {
        method: "POST",
        headers: { Authorization: `Bearer ${INTERNAL_TOKEN}` },
        body,
      }),
    );
    await write('{"link":');
    await drop();
    await write(`"${tokenIn(fiveMinutes("/login"))}"}`);
    await finish();
    expect(await statusOf(answer)).toBe(409);
  });

  test("the game can drop every code and open question", async () => {
    const asked = new Browser(world);
    await type(asked, await codeFor("/login", OTHER));
    const code = await codeFor("/login");
    await drop();
    expect(await statusOf(type(new Browser(world), code))).toBe(400);
    await confirm(asked);
    expect(asked.session()).toBeNull();
  });
});

describe("keeping codes private", () => {
  test("no answer to the game repeats a link or a code", async () => {
    const link = world.link("/login");
    const refused = await textOf(request(link));
    expect(refused).toBe('{"error":"invalid_link"}');
    const reply = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(await textOf(request(fiveMinutes("/connect")))));
    expect(Object.keys(reply).toSorted()).toEqual([
      "code",
      "expiresAt",
      "version",
    ]);
  });

  test("a code is taken only from a form on this site, never from the address", async () => {
    const code = await codeFor("/login");
    const browser = new Browser(world);
    const evil = await type(browser, code, "/code", "https://evil.example.com");
    expect(evil.status).toBe(403);
    const opened = await browser.send(`/code?code=${code}`);
    expect(await opened.text()).not.toContain(code);
    expect(
      await statusOf(
        browser.send(`/code?code=${code}`, {
          method: "POST",
          headers: { origin: ORIGIN },
        }),
      ),
    ).toBe(400);
    await type(browser, code);
    expect(await statusOf(confirm(browser, "https://evil.example.com"))).toBe(
      403,
    );
    expect(browser.session()).toBeNull();
  });
});
