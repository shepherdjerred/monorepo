import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SESSION_TTL_SECONDS, sessionHash, sessionToken } from "./auth.ts";
import { ChangeQueue } from "./change-queue.ts";
import { Identity, type IdentityKind, type Proof } from "./identity.ts";
import { openDatabase } from "./migrations.ts";
import { publicApp } from "./public.ts";
import { AccountStore } from "./store.ts";
import { noCodes } from "./test-world.ts";

const TIME = 1_800_000_000;
const PLAYER = {
  kind: "minecraft",
  subject: "11111111-1111-4111-8111-111111111111",
} as const;
const OTHER_PLAYER = {
  kind: "minecraft",
  subject: "22222222-2222-4222-8222-222222222222",
} as const;
const THIRD_PLAYER = {
  kind: "minecraft",
  subject: "33333333-3333-4333-8333-333333333333",
} as const;
const DISCORD = { kind: "discord", subject: "100000000000000001" } as const;
const OTHER_DISCORD = {
  kind: "discord",
  subject: "100000000000000002",
} as const;
const FORUM = { kind: "forum", subject: "7654321" } as const;
const EVERY_KIND = new Set<IdentityKind>(["minecraft", "discord", "forum"]);

let dir: string;
let file: string;
let store: AccountStore;
/** A second connection, for direct SQL that skips the store's own checks. */
let raw: Database;
/** When `accountWith` last acted. */
let past: number;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "storm-accounts-"));
  file = path.join(dir, "account.sqlite");
  store = new AccountStore(file, TIME);
  past = TIME - 40;
  raw = new Database(file, { strict: true });
  raw.run("PRAGMA foreign_keys = ON");
});
afterEach(async () => {
  raw.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

/** A proof issued at `at` that lasts a minute. */
function proofOf(
  identity: Identity,
  at = TIME,
  times: Partial<Proof> = {},
): Proof {
  return {
    nonce: crypto.randomUUID(),
    identity,
    issuedAt: at,
    expiresAt: at + 60,
    ...times,
  };
}

function signIn(identity: Identity, at = TIME): string {
  const token = sessionToken();
  expect(store.consume(proofOf(identity, at), token, at)).toBe(true);
  return token;
}

/** A new proof of the identity that started this session. */
function ownProof(token: string, at = TIME): Proof {
  const session = store.session(token, at);
  if (session === null) throw new Error("Expected a live session");
  return proofOf(session.source, at);
}

/** Links an identity and returns the token that replaces the old one. */
function link(token: string, identity: Identity, at = TIME): string {
  const result = store.accounts.link(
    token,
    { own: ownProof(token, at), added: proofOf(identity, at) },
    at,
  );
  if (result.status !== "linked") throw new Error(result.status);
  return result.session.token;
}

function unlink(
  token: string,
  kind: IdentityKind,
  at = TIME,
  signInKinds: ReadonlySet<IdentityKind> = EVERY_KIND,
): string {
  const own = ownProof(token, at);
  return store.accounts.unlink(token, own, { kind, signInKinds }, at).status;
}

function accountOf(token: string): string {
  const session = store.session(token, TIME);
  if (session === null) throw new Error("Expected a live session");
  return session.accountId;
}

/**
 * Creates an account and returns a session started from its first identity.
 * It happens before TIME, one second at a time, because each link refuses
 * proofs issued up to its own second.
 */
function accountWith(...identities: [Identity, ...Identity[]]): string {
  const [first, ...rest] = identities;
  let token = signIn(first, ++past);
  for (const identity of rest) token = link(token, identity, ++past);
  return token;
}

function rows(table: string): unknown[] {
  return raw.query(`SELECT * FROM ${table} ORDER BY rowid`).all();
}

function everything() {
  return [
    "accounts",
    "identities",
    "account_sessions",
    "identity_events",
    "identity_cutoffs",
    "login_nonces",
  ].map((table) => rows(table));
}

test("ending everyone's Discord sessions leaves the others", () => {
  const minecraft = signIn(PLAYER);
  const discord = [signIn(DISCORD), signIn(DISCORD)];
  // As the command does, beside the server that has the database open.
  const beside = new AccountStore(file, TIME);
  expect(beside.endSessionsFrom("discord")).toBe(2);
  beside.close();
  for (const token of discord) expect(store.session(token, TIME)).toBeNull();
  expect(store.session(minecraft, TIME)).not.toBeNull();
});

/** Runs the real entry point, as someone would in the pod. */
async function endSessions(kind: "discord" | "forum", database: string) {
  const command = Bun.spawn(
    [
      process.execPath,
      path.join(import.meta.dirname, "index.ts"),
      `--end-${kind}-sessions`,
    ],
    {
      env: { STORM_ACCOUNT_DATABASE_PATH: database },
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const output = await new Response(command.stdout).text();
  return { code: await command.exited, output };
}

test("the commands that end sessions need an existing database", async () => {
  signIn(DISCORD);
  signIn(FORUM);
  for (const [kind, name] of [
    ["discord", "Discord"],
    ["forum", "forum"],
  ] as const)
    expect(await endSessions(kind, file)).toEqual({
      code: 0,
      output: `Ended 1 ${name} sessions\n`,
    });
  const missing = path.join(dir, "missing.sqlite");
  expect(await endSessions("discord", missing)).toEqual({
    code: 1,
    output: "",
  });
  expect(await Bun.file(missing).exists()).toBe(false);
});

describe("sign-in", () => {
  test("keeps the latest username, and only for Discord", () => {
    for (const username of ["made_up", "made_up_2"])
      store.consume({ ...proofOf(DISCORD), username }, sessionToken(), TIME);
    const member = { ...proofOf(FORUM), username: "made_up_member" };
    store.consume(member, sessionToken(), TIME);
    signIn(DISCORD);
    signIn(PLAYER);
    expect(
      raw.query("SELECT kind, username FROM identities ORDER BY kind").all(),
    ).toEqual([
      { kind: "discord", username: "made_up_2" },
      { kind: "forum", username: null },
      { kind: "minecraft", username: null },
    ]);
  });

  test("creates one account for a player and reuses it", () => {
    const first = store.session(signIn(PLAYER), TIME);
    const second = store.session(signIn(PLAYER), TIME);
    expect(first).toEqual({
      accountId: expect.any(String),
      source: PLAYER,
      startedAt: TIME,
      expiresAt: TIME + SESSION_TTL_SECONDS.minecraft,
    });
    expect(second).toEqual(first);
    expect(rows("accounts")).toHaveLength(1);
  });

  test("a used proof creates neither an account nor a session", () => {
    const proof = proofOf(PLAYER);
    expect(store.consume(proof, sessionToken(), TIME)).toBe(true);
    const before = everything();
    const replay = { ...proof, identity: OTHER_PLAYER };
    expect(store.consume(replay, sessionToken(), TIME)).toBe(false);
    expect(everything()).toEqual(before);
  });

  test.each([
    ["expired", { expiresAt: TIME }],
    ["issued in the future", { issuedAt: TIME + 1 }],
    ["longer than a cutoff is kept", { expiresAt: TIME + 601 }],
  ])("refuses a proof that is %s", (_, times) => {
    const token = accountWith(OTHER_PLAYER, FORUM);
    const { accounts } = store;
    const bad = proofOf(DISCORD, TIME, times);
    const own = proofOf(OTHER_PLAYER);
    const badOwn = proofOf(OTHER_PLAYER, TIME, times);
    const good = proofOf(DISCORD);
    const kind = { kind: "forum", signInKinds: EVERY_KIND } as const;
    const before = everything();
    expect(store.consume(bad, sessionToken(), TIME)).toBe(false);
    expect([
      accounts.link(token, { own, added: bad }, TIME).status,
      accounts.merge(token, { own, other: bad }, TIME).status,
      accounts.link(token, { own: badOwn, added: good }, TIME).status,
      accounts.merge(token, { own: badOwn, other: good }, TIME).status,
      accounts.unlink(token, badOwn, kind, TIME).status,
    ]).toEqual([
      "proof-refused",
      "proof-refused",
      "confirmation-refused",
      "confirmation-refused",
      "confirmation-refused",
    ]);
    expect(everything()).toEqual(before);
  });

  test("finds the player through any identity on the account", () => {
    accountWith(PLAYER, DISCORD);
    expect(store.playerForSession(signIn(DISCORD), TIME)).toBe(PLAYER.subject);
    expect(store.playerForSession(signIn(FORUM), TIME)).toBeNull();
  });

  test("a forum session ends after 12 hours and a Minecraft one after 30 days", () => {
    const forum = signIn(FORUM);
    const minecraft = signIn(PLAYER);
    const halfDay = TIME + 12 * 60 * 60;
    expect(store.session(forum, halfDay - 1)).not.toBeNull();
    expect(store.session(forum, halfDay)).toBeNull();
    const month = TIME + 30 * 24 * 60 * 60;
    expect(store.session(minecraft, month - 1)).not.toBeNull();
    expect(store.session(minecraft, month)).toBeNull();
    expect(SESSION_TTL_SECONDS.forum).toBe(12 * 60 * 60);
  });
});

function linkStatus(token: string, identity: Identity, at = TIME): string {
  const proofs = { own: proofOf(PLAYER, at), added: proofOf(identity, at) };
  return store.accounts.link(token, proofs, at).status;
}

describe("link", () => {
  test("links one identity of each kind, and repeating a link is harmless", () => {
    const token = accountWith(PLAYER, DISCORD, FORUM);
    expect(store.accounts.identities(accountOf(token))).toEqual([
      DISCORD,
      FORUM,
      PLAYER,
    ]);
    const before = everything();
    expect(linkStatus(token, DISCORD)).toBe("already-linked");
    expect(everything()).toEqual(before);
  });

  test("ends every session on the account and replaces the caller's", () => {
    const stolen = signIn(DISCORD);
    const caller = signIn(DISCORD);
    const account = accountOf(caller);
    const later = TIME + 50;
    const proofs = { own: proofOf(DISCORD), added: proofOf(PLAYER) };
    const result = store.accounts.link(caller, proofs, later);
    if (result.status !== "linked") throw new Error(result.status);
    expect(store.session(stolen, later)).toBeNull();
    expect(store.session(caller, later)).toBeNull();
    // The end time does not move, so linking cannot stretch a session.
    const expiresAt = TIME + SESSION_TTL_SECONDS.discord;
    expect(result.session.expiresAt).toBe(expiresAt);
    expect(store.session(result.session.token, later)).toEqual({
      accountId: account,
      source: DISCORD,
      startedAt: TIME,
      expiresAt,
    });
    expect(rows("account_sessions")).toHaveLength(1);
  });

  test("refuses a taken identity, a second of the same kind, and a dead session", () => {
    const token = accountWith(PLAYER);
    accountWith(OTHER_PLAYER, FORUM);
    const ended = signIn(PLAYER);
    store.signOut(ended);
    const before = everything();
    expect(linkStatus(token, FORUM)).toBe("identity-taken");
    expect(linkStatus(token, THIRD_PLAYER)).toBe("kind-taken");
    expect(linkStatus(ended, DISCORD)).toBe("signed-out");
    expect(linkStatus(sessionToken(), DISCORD)).toBe("signed-out");
    expect(everything()).toEqual(before);
    const month = TIME + SESSION_TTL_SECONDS.minecraft;
    expect(linkStatus(token, DISCORD, month)).toBe("signed-out");
  });

  test("uses both proofs up, but leaves refused ones for a merge", () => {
    const token = accountWith(PLAYER);
    accountWith(DISCORD);
    const own = proofOf(PLAYER);
    const other = proofOf(DISCORD);
    const { accounts } = store;
    expect(accounts.link(token, { own, added: other }, TIME).status).toBe(
      "identity-taken",
    );
    expect(accounts.merge(token, { own, other }, TIME).status).toBe("merged");
    const forum = proofOf(FORUM);
    const second = accountWith(OTHER_PLAYER);
    const proofs = { own: proofOf(OTHER_PLAYER), added: forum };
    expect(accounts.link(second, proofs, TIME).status).toBe("linked");
    for (const { nonce } of [own, other, forum, proofs.own])
      expect(
        raw.query("SELECT 1 FROM login_nonces WHERE nonce = ?").all(nonce),
      ).toHaveLength(1);
  });

  test("refuses to count one proof twice", () => {
    const token = accountWith(PLAYER);
    const own = proofOf(PLAYER);
    const added = { ...own, identity: DISCORD };
    const before = everything();
    expect(() => store.accounts.link(token, { own, added }, TIME)).toThrow(
      "UNIQUE",
    );
    expect(everything()).toEqual(before);
  });

  test("processes racing to link one identity leave it on exactly one account", async () => {
    const players = Array.from({ length: 6 }, () => crypto.randomUUID());
    const tokens = players.map((subject) =>
      accountWith({ kind: "minecraft", subject }),
    );
    const accounts = tokens.map((token) => accountOf(token));
    // Separate processes, because one connection cannot race itself. Each opens
    // the database, says so, and links only when every process is ready.
    const script = `
      const { AccountStore } = await import(${JSON.stringify(path.join(import.meta.dirname, "store.ts"))});
      const store = new AccountStore(${JSON.stringify(file)}, ${String(TIME)});
      process.stdout.write("ready\\n");
      let args;
      for await (const chunk of process.stdin) { args = JSON.parse(String(chunk)); break; }
      process.stdout.write(store.accounts.link(...args).status);
      process.exit(0);
    `;
    const racers = tokens.map((token) => {
      const child = Bun.spawn([process.execPath, "-e", script], {
        cwd: import.meta.dirname,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
        windowsHide: true,
      });
      return { child, token, output: child.stdout.getReader() };
    });
    const read = async ({ output }: (typeof racers)[number]) => {
      const { value } = await output.read();
      return new TextDecoder().decode(value);
    };
    const ready = await Promise.all(racers.map(async (racer) => read(racer)));
    expect(ready).toEqual(tokens.map(() => "ready\n"));
    for (const { child, token } of racers) {
      void child.stdin.write(
        JSON.stringify([
          token,
          { own: ownProof(token), added: proofOf(DISCORD) },
          TIME,
        ]),
      );
      void child.stdin.end();
    }
    const results = await Promise.all(racers.map(async (racer) => read(racer)));
    await Promise.all(racers.map(async ({ child }) => child.exited));
    // The losers' proofs date from the winner's second, so its cutoff refuses them.
    expect(results.toSorted()).toEqual([
      "linked",
      ...Array.from({ length: 5 }, () => "proof-refused"),
    ]);
    const winner = accounts[results.indexOf("linked")];
    expect(
      raw
        .query("SELECT account_id FROM identities WHERE kind = 'discord'")
        .all(),
    ).toEqual([{ account_id: winner }]);
  }, 15_000);
});

describe("unlink", () => {
  test("ends every session, refuses older proofs, and frees the identity", () => {
    const minecraft = accountWith(PLAYER, FORUM);
    const end = store.session(minecraft, TIME)?.expiresAt;
    const others = [signIn(FORUM), signIn(PLAYER)];
    const result = store.accounts.unlink(
      minecraft,
      ownProof(minecraft),
      { kind: "forum", signInKinds: EVERY_KIND },
      TIME,
    );
    if (result.status !== "unlinked" || result.session === null)
      throw new Error("Expected a new session");
    for (const old of [minecraft, ...others])
      expect(store.session(old, TIME)).toBeNull();
    expect(store.session(result.session.token, TIME)?.expiresAt).toBe(end);
    for (const identity of [PLAYER, FORUM])
      expect(store.consume(proofOf(identity), sessionToken(), TIME)).toBe(
        false,
      );
    accountWith(OTHER_PLAYER);
    expect(
      store.consume(proofOf(FORUM, TIME + 1), sessionToken(), TIME + 1),
    ).toBe(true);
  });

  test("leaves nobody signed in when the caller used what it removes", () => {
    const minecraft = accountWith(PLAYER, DISCORD);
    const discord = signIn(DISCORD, TIME + 1);
    const result = store.accounts.unlink(
      discord,
      ownProof(discord, TIME + 1),
      { kind: "discord", signInKinds: EVERY_KIND },
      TIME + 1,
    );
    expect(result).toEqual({ status: "unlinked", session: null });
    for (const old of [minecraft, discord])
      expect(store.session(old, TIME + 1)).toBeNull();
  });

  test("refuses the last way to sign in, an unlinked kind, and a dead session", () => {
    const token = accountWith(PLAYER, DISCORD);
    const single = accountWith(OTHER_PLAYER);
    const ended = signIn(PLAYER);
    store.signOut(ended);
    const before = everything();
    expect(unlink(single, "minecraft")).toBe("last-sign-in");
    // Discord is linked, but nobody can sign in with it yet.
    expect(unlink(token, "minecraft", TIME, new Set(["minecraft"]))).toBe(
      "last-sign-in",
    );
    expect(unlink(token, "forum")).toBe("not-linked");
    const discord = { kind: "discord", signInKinds: EVERY_KIND } as const;
    expect(
      store.accounts.unlink(ended, proofOf(PLAYER), discord, TIME).status,
    ).toBe("signed-out");
    expect(everything()).toEqual(before);
  });

  test("uses its proof up only when it succeeds", () => {
    const token = accountWith(PLAYER, DISCORD);
    const own = proofOf(DISCORD);
    const attempt = (kind: IdentityKind) =>
      store.accounts.unlink(token, own, { kind, signInKinds: EVERY_KIND }, TIME)
        .status;
    expect(attempt("forum")).toBe("not-linked");
    expect(attempt("discord")).toBe("unlinked");
    expect(store.consume(own, sessionToken(), TIME)).toBe(false);
  });
});

describe("a stolen session", () => {
  test("cannot link, merge or unlink without proof of its own account", () => {
    // The thief can prove only identities of their own.
    const token = accountWith(PLAYER, DISCORD);
    accountWith(FORUM);
    const kind = { kind: "minecraft", signInKinds: EVERY_KIND } as const;
    const { accounts } = store;
    const before = everything();
    for (const own of [proofOf(FORUM), proofOf(OTHER_PLAYER)]) {
      const mine = proofOf(FORUM);
      expect([
        accounts.link(token, { own, added: mine }, TIME).status,
        accounts.merge(token, { own, other: mine }, TIME).status,
        accounts.unlink(token, own, kind, TIME).status,
      ]).toEqual([
        "confirmation-refused",
        "confirmation-refused",
        "confirmation-refused",
      ]);
    }
    expect(everything()).toEqual(before);
  });
});

describe("proofs issued before an account grew", () => {
  test("no longer open it after a link, but later ones do", () => {
    const token = accountWith(PLAYER, DISCORD);
    const early = [PLAYER, DISCORD, FORUM].map((identity) => proofOf(identity));
    link(token, FORUM, TIME + 5);
    for (const proof of early)
      expect(store.consume(proof, sessionToken(), TIME + 6)).toBe(false);
    for (const identity of [PLAYER, DISCORD, FORUM]) signIn(identity, TIME + 6);
  });

  test("no longer open it after a merge, from either account", () => {
    const token = accountWith(PLAYER);
    accountWith(DISCORD, FORUM);
    const early = [PLAYER, DISCORD, FORUM].map((identity) => proofOf(identity));
    const later = TIME + 5;
    const proofs = {
      own: proofOf(PLAYER, later),
      other: proofOf(DISCORD, later),
    };
    expect(store.accounts.merge(token, proofs, later).status).toBe("merged");
    for (const proof of early)
      expect(store.consume(proof, sessionToken(), TIME + 6)).toBe(false);
    for (const identity of [PLAYER, DISCORD, FORUM]) signIn(identity, TIME + 6);
  });
});

function mergeStatus(token: string, identity: Identity): string {
  const proofs = { own: proofOf(PLAYER), other: proofOf(identity) };
  return store.accounts.merge(token, proofs, TIME).status;
}

describe("merge", () => {
  test("moves every identity and ends every session on both accounts", () => {
    const absorbed = accountWith(DISCORD, FORUM);
    const caller = accountWith(PLAYER);
    const keep = accountOf(caller);
    const absorbedId = accountOf(absorbed);
    const ended = [absorbed, signIn(FORUM), signIn(PLAYER), caller];
    const proofs = { own: proofOf(PLAYER), other: proofOf(DISCORD) };
    const result = store.accounts.merge(caller, proofs, TIME);
    if (result.status !== "merged") throw new Error(result.status);
    expect(store.accounts.identities(keep)).toEqual([DISCORD, FORUM, PLAYER]);
    expect(store.accounts.identities(absorbedId)).toEqual([]);
    expect(rows("accounts")).toHaveLength(1);
    for (const token of ended) expect(store.session(token, TIME)).toBeNull();
    expect(store.session(result.session.token, TIME)).toMatchObject({
      accountId: keep,
      source: PLAYER,
    });
    expect(rows("account_sessions")).toHaveLength(1);
    expect(accountOf(signIn(FORUM, TIME + 1))).toBe(keep);
  });

  test("refuses accounts that hold the same kind, and changes nothing", () => {
    const token = accountWith(PLAYER, DISCORD);
    accountWith(OTHER_PLAYER, OTHER_DISCORD, FORUM);
    const before = everything();
    const proofs = { own: proofOf(PLAYER), other: proofOf(OTHER_DISCORD) };
    expect(store.accounts.merge(token, proofs, TIME)).toEqual({
      status: "kind-conflict",
      kinds: ["discord", "minecraft"],
    });
    expect(everything()).toEqual(before);
  });

  test("refuses an unknown identity, its own account, and a dead session", () => {
    const token = accountWith(PLAYER, DISCORD);
    accountWith(OTHER_PLAYER);
    const before = everything();
    expect(mergeStatus(token, FORUM)).toBe("unknown-identity");
    expect(mergeStatus(token, DISCORD)).toBe("same-account");
    expect(mergeStatus(sessionToken(), OTHER_PLAYER)).toBe("signed-out");
    expect(everything()).toEqual(before);
  });
});

function endForum(issuedThrough: number, now = issuedThrough): number {
  return store.accounts.endSessionsFrom(
    FORUM,
    {
      issuedThrough,
      startedBefore: Number.MAX_SAFE_INTEGER,
      endsRemovals: true,
    },
    now,
  );
}

const names = (set: readonly Identity[]) =>
  set.map(({ kind }) => kind).join("+");

const news = () =>
  (store.notices.waiting(undefined) ?? []).map(
    ({ playerId, action, kind }) => `${playerId.slice(0, 1)} ${action} ${kind}`,
  );

describe("every pair of accounts", () => {
  const SETS = [
    [PLAYER],
    [DISCORD],
    [FORUM],
    [PLAYER, DISCORD],
    [PLAYER, FORUM],
    [DISCORD, FORUM],
    [PLAYER, DISCORD, FORUM],
  ] as const;
  const TWIN = {
    minecraft: OTHER_PLAYER,
    discord: OTHER_DISCORD,
    forum: { kind: "forum", subject: "7654322" },
  } as const;
  const pairs = SETS.flatMap((yours) =>
    SETS.map((theirs) => ({
      yours,
      theirs,
      label: `${names(yours)} with ${names(theirs)}`,
      shared: theirs
        .filter(({ kind }) => yours.some((held) => held.kind === kind))
        .map(({ kind }) => kind),
    })),
  );

  test("covers 12 merges and 37 refusals", () => {
    expect(pairs.filter(({ shared }) => shared.length === 0)).toHaveLength(12);
    expect(pairs).toHaveLength(49);
  });

  test.each(pairs)("$label", ({ yours, theirs, shared }) => {
    const [first, ...rest] = theirs.map(({ kind }) => TWIN[kind]);
    if (first === undefined) throw new Error("Empty account");
    const other = accountWith(first, ...rest);
    const [own, ...more] = yours;
    const token = accountWith(own, ...more);
    const before = everything();
    const result = store.accounts.merge(
      token,
      { own: ownProof(token), other: proofOf(first) },
      TIME,
    );
    if (shared.length > 0) {
      expect(result).toMatchObject({ status: "kind-conflict" });
      if (result.status === "kind-conflict")
        expect(new Set(result.kinds)).toEqual(new Set(shared));
      expect(everything()).toEqual(before);
      return;
    }
    if (result.status !== "merged") throw new Error(result.status);
    expect(
      store.accounts.identities(accountOf(result.session.token)),
    ).toHaveLength(yours.length + theirs.length);
    expect([token, other].map((old) => store.session(old, TIME))).toEqual([
      null,
      null,
    ]);
    expect([token, other].map((old) => store.endReason(old, TIME))).toEqual([
      "merged",
      "merged",
    ]);
  });
});

describe("notices for the player", () => {
  test("say what was added and removed, from the player's side", () => {
    const token = accountWith(DISCORD, PLAYER);
    expect(news()).toEqual(["1 added discord"]);
    link(token, FORUM);
    expect(news()).toEqual(["1 added discord", "1 added forum"]);
  });

  test("tell a player who arrives by a merge about everything there", () => {
    accountWith(PLAYER);
    const token = accountWith(DISCORD, FORUM);
    store.accounts.merge(
      token,
      { own: ownProof(token), other: proofOf(PLAYER) },
      TIME,
    );
    expect(news()).toEqual(["1 added discord", "1 added forum"]);
  });

  test("tell a player who was removed, and never name a Discord user", () => {
    const token = accountWith(DISCORD, PLAYER);
    unlink(token, "minecraft");
    expect(news()).toEqual(["1 added discord", "1 removed minecraft"]);
    expect(JSON.stringify(rows("player_notices"))).not.toContain(
      DISCORD.subject,
    );
  });

  test("wait 90 days for the player, then go", () => {
    accountWith(DISCORD, PLAYER);
    signIn(FORUM, TIME + 89 * 24 * 60 * 60);
    expect(news()).toHaveLength(1);
    signIn(FORUM, TIME + 90 * 24 * 60 * 60);
    expect(news()).toEqual([]);
  });
});

describe("ending an identity's sessions", () => {
  test("ends the ones it started, on every device", () => {
    const minecraft = accountWith(PLAYER, FORUM);
    const forum = [signIn(FORUM), signIn(FORUM)];
    expect(endForum(TIME)).toBe(2);
    for (const token of forum) expect(store.session(token, TIME)).toBeNull();
    expect(store.session(minecraft, TIME)).not.toBeNull();
    expect(endForum(TIME)).toBe(0);
  });

  test("refuses proofs issued before it, and accepts later ones", () => {
    const token = accountWith(PLAYER);
    const early = proofOf(FORUM, TIME, { expiresAt: TIME + 600 });
    const ban = TIME + 5;
    // This forum user has no account yet, and is still cut off.
    endForum(ban);
    // A late or repeated notice must not move the cutoff back.
    endForum(ban - 5, ban);
    for (const now of [ban, TIME + 599]) {
      expect(store.consume(early, sessionToken(), now)).toBe(false);
      const proofs = { own: proofOf(PLAYER, now), added: early };
      expect(store.accounts.link(token, proofs, now).status).toBe(
        "proof-refused",
      );
    }
    const at = (issuedAt: number) =>
      proofOf(FORUM, issuedAt, { expiresAt: TIME + 600 });
    expect(store.consume(at(ban), sessionToken(), TIME + 9)).toBe(false);
    expect(store.consume(at(ban + 1), sessionToken(), TIME + 9)).toBe(true);
    signIn(PLAYER, TIME + 9);
  });

  test.each([20, -20])(
    "compares only the issuer's clock when it is %i seconds off",
    (skew) => {
      // The ban happens at TIME here, and at TIME + skew on the forum's clock.
      const lasting = { expiresAt: TIME + skew + 599 };
      const before = proofOf(FORUM, TIME + skew - 1, lasting);
      const after = proofOf(FORUM, TIME + skew + 1);
      endForum(TIME + skew, TIME);
      const now = TIME + 21;
      expect(store.consume(before, sessionToken(), now)).toBe(false);
      expect(store.consume(after, sessionToken(), now)).toBe(true);
      // The cutoff outlives every proof it refused, whichever way it is off.
      const last = TIME + skew + 598;
      expect(store.consume(before, sessionToken(), last)).toBe(false);
      // One for its proofs, and one for taking it off an account.
      expect(rows("identity_cutoffs")).toHaveLength(2);
      signIn(PLAYER, TIME + skew + 600);
      expect(rows("identity_cutoffs")).toEqual([]);
    },
  );
});

test("every method that takes an identity reads other spellings or throws", () => {
  const subject = "aaaaaaaa-1111-4111-8111-111111111111";
  const upper = { kind: "minecraft", subject: subject.toUpperCase() } as const;
  const token = signIn(upper);
  expect(store.session(token, TIME)?.source.subject).toBe(subject);
  const { accounts } = store;
  expect(accounts.findOrCreate(upper, TIME)).toBe(accountOf(token));
  const own = proofOf(upper);
  const added = proofOf(upper);
  expect(accounts.link(token, { own, added }, TIME).status).toBe(
    "already-linked",
  );
  expect(accounts.merge(token, { own, other: added }, TIME).status).toBe(
    "same-account",
  );
  const kind = { kind: "minecraft", signInKinds: EVERY_KIND } as const;
  expect(accounts.unlink(token, own, kind, TIME).status).toBe("last-sign-in");
  expect(accounts.eraseUnlinked(upper)).toBe("still-linked");
  const times = {
    issuedThrough: TIME,
    startedBefore: TIME + 1,
    endsRemovals: true,
  };
  expect(accounts.endSessionsFrom(upper, times, TIME)).toBe(1);

  const wrong = { kind: "forum", subject: "042" } as const;
  const before = everything();
  const live = sessionToken();
  for (const attempt of [
    () => accounts.endSessionsFrom(wrong, times, TIME),
    () => accounts.eraseUnlinked(wrong),
    () => accounts.findOrCreate(wrong, TIME),
    () => accounts.link(live, { own, added: proofOf(wrong) }, TIME),
    () => accounts.link(live, { own: proofOf(wrong), added }, TIME),
    () => accounts.merge(live, { own, other: proofOf(wrong) }, TIME),
    () => accounts.unlink(live, proofOf(wrong), kind, TIME),
    () => store.consume(proofOf(wrong), live, TIME),
  ])
    expect(attempt).toThrow("Invalid string");
  expect(everything()).toEqual(before);
});

function subjects(): unknown[] {
  return raw
    .query("SELECT subject FROM identity_events ORDER BY id")
    .values()
    .flat();
}

describe("the record", () => {
  const DAY = 24 * 60 * 60;

  test("names each link, unlink and merge, and refuses to be rewritten", () => {
    const discord = accountWith(DISCORD);
    const caller = accountWith(PLAYER, FORUM);
    const absorbed = accountOf(discord);
    const keep = accountOf(caller);
    unlink(caller, "forum", TIME + 1);
    const again = signIn(PLAYER, TIME + 2);
    const own = ownProof(again, TIME + 2);
    store.accounts.merge(again, { own, other: proofOf(DISCORD) }, TIME + 2);
    const base = { action: "link", from_account_id: null };
    const expected = [
      { ...base, id: 1, at: TIME - 39, account_id: absorbed, ...DISCORD },
      { ...base, id: 2, at: TIME - 38, account_id: keep, ...PLAYER },
      { ...base, id: 3, at: TIME - 37, account_id: keep, ...FORUM },
      {
        ...base,
        id: 4,
        at: TIME + 1,
        action: "unlink",
        account_id: keep,
        ...FORUM,
      },
      {
        id: 5,
        at: TIME + 2,
        action: "merge",
        account_id: keep,
        from_account_id: absorbed,
        ...DISCORD,
      },
    ];
    expect(rows("identity_events")).toEqual(expected);
    for (const sql of [
      "UPDATE identity_events SET at = 0",
      "UPDATE identity_events SET subject = '1' WHERE id = 4",
      // Forum was unlinked, but nothing else may change with its subject.
      "UPDATE identity_events SET subject = NULL, at = 0 WHERE id = 4",
      "UPDATE identity_events SET subject = NULL, account_id = 'x' WHERE id = 4",
      "UPDATE OR REPLACE identity_events SET subject = NULL, id = 1 WHERE id = 4",
      // Discord is still linked.
      "UPDATE identity_events SET subject = NULL WHERE id = 5",
      "DELETE FROM identity_events",
      "INSERT OR REPLACE INTO identity_events VALUES (4, 0, 'link', 'x', NULL, 'forum', '1')",
      "REPLACE INTO identity_events VALUES (1, 0, 'link', 'x', NULL, 'forum', '1')",
    ])
      expect(() => raw.run(sql), sql).toThrow("append-only");
    expect(rows("identity_events")).toEqual(expected);
  });

  test("erases an ID 90 days after its last unlink, and keeps the events", () => {
    unlink(accountWith(PLAYER, DISCORD, FORUM), "discord");
    unlink(signIn(PLAYER, TIME + 1), "forum", TIME + 1);
    link(signIn(PLAYER, TIME + 2), FORUM, TIME + 2);
    const before = subjects();
    const write = (now: number) => signIn(OTHER_PLAYER, now);
    write(TIME + 90 * DAY - 1);
    expect(subjects()).toEqual([...before, OTHER_PLAYER.subject]);
    write(TIME + 90 * DAY);
    // Forum was linked again, so its history stays.
    expect(subjects().slice(0, before.length)).toEqual(
      before.map((subject) => (subject === DISCORD.subject ? null : subject)),
    );
    expect(
      before.filter((subject) => subject === DISCORD.subject),
    ).toHaveLength(2);
  });

  test("counts from the latest unlink", () => {
    unlink(accountWith(PLAYER, DISCORD), "discord");
    const token = link(signIn(PLAYER, TIME + 1), DISCORD, TIME + 1);
    unlink(token, "discord", TIME + DAY);
    signIn(OTHER_PLAYER, TIME + 90 * DAY);
    expect(subjects()).not.toContain(null);
    signIn(OTHER_PLAYER, TIME + 91 * DAY);
    expect(subjects()).not.toContain(DISCORD.subject);
  });

  test("erases an unlinked ID on request, but not a linked one", () => {
    const token = accountWith(PLAYER, DISCORD);
    const { accounts } = store;
    const before = everything();
    expect(accounts.eraseUnlinked(DISCORD)).toBe("still-linked");
    expect(everything()).toEqual(before);
    unlink(token, "discord");
    expect(accounts.eraseUnlinked(DISCORD)).toBe("erased");
    expect(subjects()).toEqual([PLAYER.subject, null, null]);
  });
});

function insert(account: string, kind: string, subject: string): void {
  raw.run(
    "INSERT INTO identities (kind, subject, account_id, linked_at) VALUES (?, ?, ?, 0)",
    [kind, subject, account],
  );
}

describe("the database itself", () => {
  test("refuses a shared identity and a second identity of one kind", () => {
    const account = accountOf(accountWith(PLAYER, DISCORD));
    const other = accountOf(accountWith(OTHER_PLAYER));
    expect(() => insert(other, DISCORD.kind, DISCORD.subject)).toThrow(
      "UNIQUE",
    );
    expect(() =>
      insert(account, OTHER_DISCORD.kind, OTHER_DISCORD.subject),
    ).toThrow("UNIQUE");
    expect(() => insert("missing", FORUM.kind, FORUM.subject)).toThrow(
      "FOREIGN KEY",
    );
  });

  test.each([
    ["minecraft", "AAAAAAAA-1111-4111-8111-111111111111"],
    ["minecraft", "not-a-player"],
    ["minecraft", "-".repeat(36)],
    ["minecraft", `${PLAYER.subject}\0`],
    ["discord", `${DISCORD.subject}\0`],
    ["forum", "42\0"],
    ["discord", "0100000000000000001"],
    ["discord", "123"],
    ["forum", "042"],
    ["forum", "4 2"],
    ["email", "player@example.com"],
  ])("refuses a second spelling or unknown kind: %s %j", (kind, subject) => {
    const account = accountOf(accountWith(OTHER_PLAYER));
    raw.run("DELETE FROM identities WHERE account_id = ?", [account]);
    expect(() => insert(account, kind, subject)).toThrow("CHECK");
  });

  test("refuses a session that is unowned, endless, or stores its token", () => {
    accountWith(PLAYER, FORUM);
    const other = accountOf(accountWith(OTHER_PLAYER));
    const owner = accountOf(signIn(PLAYER));
    const hash = sessionHash(sessionToken());
    const add = (
      account: string,
      source: Identity,
      lifetime: number,
      token = hash,
    ) =>
      raw.run("INSERT INTO account_sessions VALUES (?, ?, ?, ?, ?, ?)", [
        token,
        account,
        source.kind,
        source.subject,
        TIME,
        TIME + lifetime,
      ]);
    expect(() => add(other, FORUM, 60)).toThrow("FOREIGN KEY");
    for (const attempt of [
      () => add(owner, PLAYER, SESSION_TTL_SECONDS.minecraft + 1),
      () => add(owner, FORUM, SESSION_TTL_SECONDS.forum + 1),
      () => add(owner, PLAYER, 0),
      () => add(owner, PLAYER, 60, sessionToken()),
      () => add(owner, PLAYER, 60, hash.toUpperCase().replace(/^./u, "A")),
      () => add(owner, PLAYER, 60, `${hash}\0`),
      () => add(owner, PLAYER, 60, `${hash.slice(1)}\0`),
    ])
      expect(attempt).toThrow("CHECK");
    add(owner, FORUM, SESSION_TTL_SECONDS.forum);
  });

  test("waits for the disk, so a power cut cannot undo a sign-out", () => {
    const db = openDatabase(file, TIME);
    try {
      expect(db.query("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
      expect(db.query("PRAGMA journal_mode").get()).toEqual({
        journal_mode: "wal",
      });
    } finally {
      db.close();
    }
  });
});

test("the identity parser gives a player ID its one spelling", () => {
  const subject = "AAAAAAAA-1111-4111-8111-111111111111";
  expect(Identity.parse({ kind: "minecraft", subject })).toEqual({
    kind: "minecraft",
    subject: subject.toLowerCase(),
  });
  expect(Identity.safeParse({ kind: "discord", subject: "0123" }).success).toBe(
    false,
  );
});

test("no public response names the Discord or forum user on the account", async () => {
  const account = accountOf(accountWith(PLAYER, DISCORD, FORUM));
  store.replaceSnapshot(PLAYER.subject, {
    version: 1,
    playerName: "TestPlayer",
    settings: {},
  });
  const app = publicApp({
    queue: new ChangeQueue(store),
    codes: noCodes(store),
    origin: "http://localhost:7424",
    loginKey: Buffer.alloc(32, 3),
    clientRoot: "/missing-test-client",
    now: () => TIME,
    enabled: async () => true,
    redesigned: async () => false,
    connections: { enabled: async () => true, discord: null },
  });
  const headers = { cookie: `__Host-storm-account=${signIn(DISCORD)}` };
  const input = encodeURIComponent(
    JSON.stringify({ playerId: PLAYER.subject }),
  );
  const [session, settings] = await Promise.all(
    ["session", `settings?input=${input}`].map(async (procedure) => {
      const response = await app.request(`/api/trpc/${procedure}`, { headers });
      expect(response.status).toBe(200);
      return response.text();
    }),
  );
  expect(JSON.parse(session ?? "")).toEqual({
    result: { data: { playerId: PLAYER.subject, playerName: "TestPlayer" } },
  });
  for (const secret of [DISCORD.subject, FORUM.subject, account])
    expect(settings).not.toContain(secret);
});
