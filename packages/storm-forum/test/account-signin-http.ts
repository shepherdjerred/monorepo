import assert from "node:assert/strict";
import { z } from "zod";
import {
  account,
  Browser,
  connect,
  field,
  forum,
  oneTimeCode,
  words,
} from "./account-signin-browser.ts";
import {
  askForPass,
  type Cases,
  change,
  confirmLink,
  enrolTwoStep,
  events,
  fixture,
  inAdminPanel,
  linksOf,
  password,
  refused,
  shown,
  startMail,
  takeMail,
} from "./account-signin-fixture.ts";
import { endedCases } from "./account-signin-ended.ts";
import { linkCases } from "./account-signin-links.ts";
import { passkeyCases } from "./account-signin-passkeys.ts";
import { safetyCases } from "./account-signin-safety.ts";
import { staffCases } from "./account-signin-staff.ts";
import { switchCases } from "./account-signin-switch.ts";

/**
 * Signs made-up members in to the disposable forum through the fake Storm account
 * site, over HTTP as a browser does. Expectations are what the forum was seen to do.
 */
const cases: Cases = {
  "1. An existing member signs in": async () => {
    const browser = new Browser(password);
    await browser.signIn("sub-Member");
    assert.equal(await browser.viewer(), "Member");
  },

  "2. A member with two-step login is still challenged": async () => {
    const { secret } = await enrolTwoStep("TwoStep");
    const browser = new Browser(password);
    const challenge = await browser.arrive("sub-TwoStep");
    assert.match(words(challenge), /Two-step verification required/u);
    assert.equal(await browser.viewer(), undefined);
    assert.equal(browser.cookies.has("storm_user"), false);
    await browser.open(connect);
    await browser.open(`${forum}/account/`);
    assert.equal(await browser.viewer(), undefined, "Skipped the challenge");
    const answer = (code: string) =>
      browser.open(`${forum}/login/two-step`, {
        _xfToken: field(challenge, "_xfToken"),
        _xfRedirect: `${forum}/`,
        confirm: "1",
        provider: "totp",
        remember: "1",
        code,
      });
    await answer("000000");
    assert.equal(await browser.viewer(), undefined, "A wrong code signed in");
    // A code works once and enabling used this one, so answer with the next.
    await answer(oneTimeCode(secret, 1));
    assert.equal(await browser.viewer(), "TwoStep");
  },

  "5. A new member must confirm an email address": async () => {
    const browser = new Browser(password);
    const page = await browser.arrive("sub-Newcomer");
    assert.match(page, /name="email"/u);
    const join = (email: string) =>
      browser.open(`${connect}register`, {
        _xfToken: field(page, "_xfToken"),
        _xfRedirect: `${forum}/`,
        username: "Newcomer",
        email,
        accept: "1",
        timezone: "America/Los_Angeles",
      });
    await join("");
    const early = await shown("Newcomer");
    assert.equal(early.user, null, "Joined without an email address");
    // XenForo also holds newcomers who share an address with a banned member, so
    // this runs before the case that bans one.
    await join("newcomer@example.com");
    const { user } = await shown("Newcomer");
    assert.equal(user?.user_state, "email_confirm");
    assert.deepEqual(await linksOf("Newcomer"), ["sub-Newcomer"]);
    assert.doesNotMatch(await takeMail(), /^Subject: A Storm account/mu);
    const pass = await askForPass(browser);
    assert.equal(pass.status, 403, "An unconfirmed member was given a pass");
  },

  "3. A banned member gets no usable session": async () => {
    const early = new Browser(password);
    await early.signIn("sub-Banned");
    assert.equal(await early.viewer(), "Banned");
    await inAdminPanel("banning/users/add", "banning/users/0/save", {
      username: "Banned",
      ban_length: "permanent",
      user_reason: "Made-up reason",
    });
    const late = new Browser(password);
    assert.match(await late.signIn("sub-Banned"), /You have been banned/u);
    for (const browser of [early, late]) {
      assert.equal(await browser.viewer(), "HTTP 403");
      for (const page of ["/", "/account/", "/whats-new/"]) {
        const response = await browser.step(forum + page);
        assert.equal(response.status, 403, `A banned member opened ${page}`);
      }
      const start = await askForPass(browser);
      assert.equal(start.status, 403, "A banned member was given a pass");
    }
  },

  "4a. Every kind of staff is refused": async () => {
    await fixture("flag", "Admin", "is_admin");
    await fixture("flag", "Moderator", "is_moderator");
    await fixture("flag", "Badge", "is_staff");
    await fixture("group", "HiddenMod", "4");
    for (const name of ["Admin", "Moderator", "Badge", "HiddenMod"]) {
      const browser = new Browser(password);
      const page = await browser.signIn(`sub-${name}`);
      assert.ok(page.includes(refused), name);
      assert.equal(await browser.viewer(), undefined, name);
      await browser.open(connect);
      assert.equal(await browser.viewer(), undefined, `${name} retried`);
    }
  },

  "4b. Staff cannot link a Storm account": async () => {
    await fixture("unlink", "Moderator");
    const browser = new Browser(password);
    await browser.logIn("Moderator");
    assert.equal(await browser.viewer(), "Moderator");
    const refusal = await browser.signIn("sub-Spare");
    assert.ok(refusal.includes(refused));
    assert.deepEqual(await linksOf("Moderator"), []);

    // Promoted after choosing an account, before confirming with a password.
    const member = new Browser(password);
    await member.logIn("Plain");
    await fixture("unlink", "Plain");
    await change("sub-Plain", { unlink: "1" });
    const page = await member.arrive("sub-Spare");
    const confirm = (value: string) => confirmLink(member, page, value);
    await confirm("wrong");
    assert.deepEqual(await linksOf("Plain"), [], "Linked unconfirmed");
    await fixture("flag", "Plain", "is_moderator");
    await confirm(password);
    assert.deepEqual(await linksOf("Plain"), [], "Linked as staff");
    await fixture("flag", "Plain", "is_moderator", "0");
    await confirm(password);
    assert.deepEqual(await linksOf("Plain"), [], "Used a refused answer again");
    await confirmLink(member, await member.arrive("sub-Spare"));
    assert.deepEqual(await linksOf("Plain"), ["sub-Spare"]);
  },

  "6. A wrong, missing or borrowed state fails": async () => {
    for (const state of ["wrong", "missing", "borrowed"] as const) {
      const browser = new Browser(password);
      const response = await browser.follow(
        await browser.press("sub-Member"),
        1,
      );
      const callback = new URL(z.string().parse(browser.next(response)));
      if (state === "wrong") callback.searchParams.set("state", "a".repeat(32));
      if (state === "missing") callback.searchParams.delete("state");
      const visitor = state === "borrowed" ? new Browser(password) : browser;
      await events();
      await visitor.open(callback.href);
      assert.equal(await visitor.viewer(), undefined, state);
      const seen = await events();
      assert.ok(
        !seen.some((event) => "token" in event),
        `The forum spent a code with a ${state} state`,
      );
    }
  },

  "7. A guest's pass returns after login and works once": async () => {
    const browser = new Browser(password);
    const html = await browser.open(`${account}/login/forum`);
    assert.match(browser.url, /\/login\/\?/u);
    const done = await browser.step(`${forum}/login/login`, {
      _xfToken: field(html, "_xfToken"),
      _xfRedirect: field(html, "_xfRedirect"),
      login: "Plain",
      password,
    });
    const issued = await browser.follow(done, 1);
    const pass = z.string().parse(browser.next(issued));
    assert.ok(pass.startsWith(`${account}/login/forum/callback?pass=`));
    assert.match(
      await new Browser(password).open(pass),
      /Refused: other browser/u,
    );
    assert.match(
      await browser.open(pass),
      /Signed in as forum member \d+, Plain$/u,
    );
    assert.match(await browser.open(pass), /Refused: replay/u);
    const altered = `${pass.slice(0, -2)}${pass.endsWith("AA") ? "BB" : "AA"}`;
    assert.match(await browser.open(altered), /Refused: signature/u);
    const bare = await browser.step(`${forum}/storm-account-pass/`);
    assert.equal(bare.status, 404);
  },
};

// Installing leaves sign-in off, and the switch cases end with it on. The staff and link cases change who may sign in, so the plain ones come first.
const all = {
  ...switchCases,
  ...cases,
  ...staffCases,
  ...linkCases,
  ...passkeyCases,
  ...safetyCases,
  ...endedCases,
};
const members = [
  "Member TwoStep Banned Admin Moderator Badge HiddenMod Plain",
  "Promoted1 Promoted2 Promoted3 Promoted4 Promoted5 Promoted6",
  "PromptStorm PromptTyped PromptMixed Passwordless Hashed",
  "Reported Silent Refused Unlinked Named Merged Deleted Linked Owner Changer Kept",
  "Keyed KeyedTwoStep Keyless Bare SwitchStorm SwitchTyped Ended",
  "EndBan EndPassword EndReset EndAdmin EndLogin EndOthers EndState EndDelete EndMerge EndKept EndSlow EndOff EndLocked OfferOff OfferOn OfferAgain SwitchMember SwitchHelper SwitchManager",
].join(" ");
await startMail();
const ids = z
  .record(z.string(), z.number())
  .parse(await fixture("setup", ...members.split(" ")));
// The account site knows these links too, as after any report it accepted.
for (const [name, id] of Object.entries(ids))
  await change(`sub-${name}`, { member: String(id) });
let failures = 0;
for (const [name, check] of Object.entries(all)) {
  try {
    await check();
    process.stdout.write(`pass  ${name}\n`);
  } catch (error) {
    failures++;
    process.stdout.write(
      `FAIL  ${name}\n${String(error).replaceAll(password, "<redacted>")}\n`,
    );
  }
}
if (failures > 0) process.exit(1);
