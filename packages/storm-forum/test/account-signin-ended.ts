import assert from "node:assert/strict";
import { z } from "zod";
import { account, Browser, field, forum } from "./account-signin-browser.ts";
import {
  askForPass,
  type Cases,
  change,
  events,
  fixture,
  inAdminPanel,
  linksOf,
  memberId,
  passStatus,
  password,
  restartForum,
  runJobs,
  takeErrors,
  takeMail,
} from "./account-signin-fixture.ts";

const changed = `${password}-again`;
const EndedSchema = z.object({
  ended: z.object({
    member: z.number(),
    reason: z.string(),
    through: z.number(),
    nonce: z.string(),
  }),
});

/** What the account site was told since the last call, after the forum's queued jobs have run. */
async function told() {
  await takeMail();
  const seen = await events();
  assert.ok(!seen.some((event) => event["refused"] === "ended"));
  return seen
    .filter((event) => "ended" in event)
    .map((event) => EndedSchema.parse(event).ended);
}
const reasons = async () => {
  const messages = await told();
  return messages.map(({ member, reason }) => [member, reason]);
};
const ban = async (name: string) =>
  inAdminPanel("banning/users/add", "banning/users/0/save", {
    username: name,
    ban_length: "permanent",
    user_reason: "Made-up reason",
  });
/** Messages that are still waiting, now due. */
const hurry = async () => z.number().parse(await fixture("hurry"));
const stored = async (name: string) => fixture("stored-password", name);

async function changePassword(name: string) {
  const browser = new Browser(password);
  await browser.logIn(name);
  const page = `${forum}/account/security`;
  await browser.open(page, {
    _xfToken: field(await browser.open(page), "_xfToken"),
    old_password: password,
    password: changed,
    password_confirm: changed,
  });
  assert.equal(await browser.viewer(), name);
}

/** Sets a new password from the emailed link, as someone who forgot theirs. */
async function resetPassword(name: string) {
  const browser = new Browser(password);
  const page = `${forum}/lost-password/`;
  await browser.open(page, {
    _xfToken: field(await browser.open(page), "_xfToken"),
    email: `${name.toLowerCase()}@example.com`,
  });
  const encoded = await takeMail();
  const mail = encoded.replaceAll(/=\r?\n/gu, "");
  const link = /https?:\/\/[^\s"<>()]*\/lost-password\/[^\s"<>()]*/u.exec(
    mail.replaceAll("=3D", "="),
  )?.[0];
  assert.ok(link !== undefined, "The forum emailed no reset link");
  const address = link.replaceAll("&amp;", "&");
  const form = await browser.open(address);
  await browser.open(address, {
    _xfToken: field(form, "_xfToken"),
    c: new URL(address).searchParams.get("c") ?? "",
    password: changed,
    password_confirm: changed,
  });
}

export const endedCases: Cases = {
  "33. A ban is told to the account site once": async () => {
    await told();
    const id = await memberId("EndBan");
    await ban("EndBan");
    assert.deepEqual(await reasons(), [[id, "banned"]]);
    assert.deepEqual(await reasons(), []);
    assert.equal(await hurry(), 0);
  },

  "34. Every new password is told, and a login never is": async () => {
    for (const name of ["EndPassword", "EndReset", "EndAdmin"]) {
      const before = await stored(name);
      const id = await memberId(name);
      if (name === "EndPassword") await changePassword(name);
      if (name === "EndReset") await resetPassword(name);
      if (name === "EndAdmin") {
        await fixture("new-password", name, changed, "undo");
        assert.deepEqual(await reasons(), [], "Told of a change that was lost");
        await fixture("new-password", name, changed, "keep");
      }
      assert.notEqual(await stored(name), before, `${name} has the old one`);
      assert.deepEqual(await reasons(), [[id, "password_changed"]], name);
    }

    await fixture("weaken-hash", "EndLogin");
    const weak = await stored("EndLogin");
    const browser = new Browser(password);
    await browser.logIn("EndLogin");
    assert.equal(await browser.viewer(), "EndLogin");
    assert.notEqual(await stored("EndLogin"), weak, "XenForo kept the hash");
    await new Browser(password).logIn("EndLogin");
    await new Browser(password).signIn("sub-EndLogin");
    assert.deepEqual(await reasons(), []);
  },

  "35. Signing out the other browsers is told as that": async () => {
    await fixture("age-password", "EndOthers", "61");
    const browser = new Browser(password);
    await browser.logIn("EndOthers");
    const page = `${forum}/storm-sign-out-others/`;
    for (const status of [200, 429, 429]) {
      const done = await browser.step(page, {
        _xfToken: field(await browser.open(page), "_xfToken"),
      });
      assert.equal(done.status, status);
    }
    assert.equal(await browser.viewer(), "EndOthers");
    const id = await memberId("EndOthers");
    assert.deepEqual(await reasons(), [[id, "signed_out"]]);
    // The limit is for that button alone.
    await ban("EndOthers");
    assert.deepEqual(await reasons(), [[id, "banned"]]);
  },

  "36. Closing an account is told, and opening it again is not": async () => {
    const id = await memberId("EndState");
    for (const [column, shut, open] of [
      ["user_state", "disabled", "valid"],
      ["user_state", "rejected", "valid"],
      ["security_lock", "change", ""],
      ["security_lock", "reset", ""],
    ] as const) {
      await fixture("set", "EndState", column, shut);
      assert.deepEqual(await reasons(), [[id, "disabled"]], shut);
      await fixture("set", "EndState", column, open);
      assert.deepEqual(await reasons(), [], `Left ${shut}`);
    }
  },

  "36b. A locked member gets no pass": async () => {
    for (const lock of ["change", "reset"]) {
      const browser = new Browser(password);
      await browser.logIn("EndLocked");
      assert.equal(await passStatus(browser), 200);
      await fixture("set", "EndLocked", "security_lock", lock);
      // XenForo answers with a page of its own, so the account site hears nothing.
      await events();
      await askForPass(browser);
      assert.ok(browser.url.startsWith(`${forum}/`), `${lock}: ${browser.url}`);
      const seen = await events();
      assert.ok(!seen.some((event) => "signedIn" in event), lock);
      await fixture("set", "EndLocked", "security_lock", "");
    }
    await told();
  },

  "37. Deleting and merging are told for the member that goes": async () => {
    const gone = await memberId("EndDelete");
    await inAdminPanel(
      `users/enddelete.${String(gone)}/delete`,
      `users/enddelete.${String(gone)}/delete`,
      { rename: "0", rename_to: "" },
    );
    assert.deepEqual(await reasons(), [[gone, "deleted"]]);

    const source = await memberId("EndMerge");
    await inAdminPanel(
      `users/endmerge.${String(source)}/merge`,
      `users/endmerge.${String(source)}/merge`,
      { username: "EndKept" },
    );
    await runJobs();
    assert.deepEqual(await reasons(), [[source, "deleted"]]);
  },

  "38. A dead, slow or older account site changes nothing here": async () => {
    await takeErrors();
    const id = await memberId("EndSlow");
    await change("sub-EndSlow", { "fail-ended": "-1" });
    const began = Date.now();
    await ban("EndSlow");
    assert.ok(Date.now() - began < 4000, "The ban waited for the account site");
    const sent = [];
    for (const failure of ["-1", "404", "503"]) {
      await change("sub-EndSlow", { "fail-ended": failure });
      assert.equal(await hurry(), 1, failure);
      sent.push(...(await told()));
      assert.deepEqual(await told(), [], "Tried again at once");
    }
    await change("sub-EndSlow", {});
    await hurry();
    sent.push(...(await told()));
    assert.equal(sent.length, 4);
    assert.equal(new Set(sent.map(({ nonce }) => nonce)).size, 4);
    assert.equal(new Set(sent.map(({ through }) => through)).size, 1);
    assert.ok(sent.every(({ member }) => member === id));
    assert.equal(await hurry(), 0);
    assert.equal(await takeErrors(), "");
  },

  "40. The removal link shows only while the sign-in is offered": async () => {
    const provider = "connected-accounts/storm_account";
    const removal = `href="${account}/accounts/forum/remove"`;
    for (const [name, offered] of [
      ["OfferOff", false],
      ["OfferOn", true],
      ["OfferAgain", false],
    ] as const) {
      await (offered
        ? inAdminPanel(`${provider}/edit`, `${provider}/save`, {
            "options[enabled]": "1",
          })
        : inAdminPanel(`${provider}/deactivate`, `${provider}/deactivate`, {}));
      await told();
      const id = await memberId(name);
      const browser = new Browser(password);
      await browser.logIn(name);
      const page = await browser.open(`${forum}/account/security`);
      assert.equal(page.includes(removal), offered, `${name}: page`);

      await changePassword(name);
      const mail = await takeMail();
      assert.match(mail, /^Subject: .*password/imu, name);
      assert.equal(mail.includes(removal), offered, `${name}: email`);
      await ban(name);
      assert.deepEqual(await reasons(), [
        [id, "password_changed"],
        [id, "banned"],
      ]);
      assert.deepEqual(await linksOf(name), [`sub-${name}`]);
    }
    await inAdminPanel(`${provider}/edit`, `${provider}/save`, {
      "options[enabled]": "1",
    });
  },

  "39. Removing a link tells nothing, nor does anything while off":
    async () => {
      await fixture("unlink", "EndKept");
      assert.deepEqual(await reasons(), []);
      const off = ["ORIGIN", "CLIENT_SECRET", "PASS_KEY"].map(
        (key) => `STORM_FORUM_ACCOUNT_${key}=`,
      );
      await restartForum(...off);
      try {
        await ban("EndOff");
      } finally {
        await restartForum();
      }
      assert.equal(await hurry(), 0);
    },
};
