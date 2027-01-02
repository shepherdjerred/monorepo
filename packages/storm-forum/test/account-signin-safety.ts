import assert from "node:assert/strict";
import path from "node:path";
import {
  account,
  Browser,
  connect,
  field,
  forum,
  words,
} from "./account-signin-browser.ts";
import {
  assertRefused,
  type Cases,
  change,
  confirmLink,
  exists,
  fixture,
  inContainer,
  linksOf,
  memberId,
  passStatus,
  password,
  restartForum,
  takeErrors,
  takeMail,
} from "./account-signin-fixture.ts";

const changed = `${password}-changed`;

async function withoutSession(browser: Browser) {
  browser.cookies.delete("storm_session");
  return browser.viewer();
}

async function changePassword(browser: Browser) {
  const page = `${forum}/account/security`;
  await browser.open(page, {
    _xfToken: field(await browser.open(page), "_xfToken"),
    old_password: password,
    password: changed,
    password_confirm: changed,
  });
}

/** Stops after the account site's answer, then goes on with the site failing. */
async function attempt(failure: string, age: string) {
  const browser = new Browser(password);
  const pressed = await browser.press("sub-Linked");
  const next = browser.next(await browser.follow(pressed, 2));
  assert.ok(next !== undefined, "The forum did not take the answer");
  await change("sub-Linked", { "fail-info": failure });
  await fixture("age-answer", age);
  const last = await browser.step(next);
  const page = words(await last.text());
  assert.equal(await browser.viewer(), undefined);
  await change("sub-Linked", {});
  return { status: last.status, page };
}

/** The command in the README that an operator runs before an older image serves a page. */
async function endSessions() {
  const readme = await Bun.file(
    path.resolve(import.meta.dirname, "../README.md"),
  ).text();
  const script = /php -r '(?<script>[^']*xf_session[^']*)'/u.exec(readme)
    ?.groups?.["script"];
  assert.ok(script !== undefined, "The README has no command to end sessions");
  await inContainer(["php", "-r", script]);
}

export const safetyCases: Cases = {
  "25. Changing the password keeps this browser and ends the others":
    async () => {
      const browser = new Browser(password);
      const other = new Browser(password);
      for (const each of [browser, other]) await each.logIn("Changer");
      await takeMail();
      await changePassword(browser);
      const mail = await takeMail();
      assert.ok(mail.includes(`${account}/accounts/forum/remove`));
      await fixture("flag", "Changer", "is_moderator");
      assert.equal(await browser.viewer(), "Changer");
      assert.equal(await passStatus(browser), 200);
      assert.equal(await withoutSession(browser), "Changer");
      assert.equal(await other.viewer(), undefined);
      assert.equal(await withoutSession(other), undefined);
    },

  "26. Turning sign-in off gives a promoted member nothing back": async () => {
    const storm = new Browser(password);
    await storm.signIn("sub-SwitchStorm");
    const kept = new Browser(password);
    await kept.signIn("sub-SwitchStorm");
    const typed = new Browser(password);
    await typed.logIn("SwitchTyped");
    for (const name of ["SwitchStorm", "SwitchTyped"]) {
      await fixture("flag", name, "is_moderator");
    }
    const keys = ["ORIGIN", "CLIENT_SECRET", "PASS_KEY"].map(
      (key) => `STORM_FORUM_ACCOUNT_${key}=`,
    );
    await restartForum(...keys);
    try {
      assert.equal(await passStatus(typed), 404, "Sign-in is still on");
      assert.equal(await storm.viewer(), undefined, "Revived a Storm session");
      assert.equal(await withoutSession(kept), undefined, "Revived a stay");
      assert.equal(await typed.viewer(), "SwitchTyped", "Lost a session");
      const again = new Browser(password);
      await again.logIn("SwitchStorm");
      assert.equal(await again.viewer(), "SwitchStorm", "Shut staff out");
    } finally {
      await restartForum();
    }
    assert.equal(await storm.viewer(), undefined);
  },

  "27. The command to run before an older image ends every session":
    async () => {
      const storm = new Browser(password);
      await storm.signIn("sub-Ended");
      const typed = new Browser(password);
      await typed.logIn("Ended");
      await endSessions();
      for (const browser of [storm, typed]) {
        assert.equal(await browser.viewer(), undefined);
        assert.equal(await withoutSession(browser), undefined);
      }
    },

  "28. A member can sign out their other browsers": async () => {
    const page = `${forum}/storm-sign-out-others/`;
    const owner = new Browser(password);
    const thief = new Browser(password);
    const thiefKept = new Browser(password);
    const stranger = new Browser(password);
    const storm = new Browser(password);
    await fixture("age-password", "Owner", "61");
    for (const each of [owner, thief, thiefKept]) await each.logIn("Owner");
    await stranger.logIn("Member");
    await storm.signIn("sub-Owner");
    // Someone who holds a copy of the owner's own session.
    const copy = new Browser(password);
    for (const [name, value] of owner.cookies) copy.cookies.set(name, value);
    const everyone = [owner, thief, thiefKept, storm, copy];

    const guest = await new Browser(password).open(page);
    assert.match(guest, /name="login"/u);
    const refused = await storm.step(page);
    assert.equal(refused.status, 403);
    const html = await owner.open(page);
    assert.match(words(html), /logged in as Owner/u);
    await owner.step(page, { _xfToken: "0,forged" });
    for (const each of everyone) assert.equal(await each.viewer(), "Owner");

    const done = await owner.open(page, { _xfToken: field(html, "_xfToken") });
    assert.match(words(done), /other browsers are signed out/u);
    assert.equal(await owner.viewer(), "Owner");
    assert.equal(await passStatus(owner), 200);
    assert.equal(await withoutSession(owner), "Owner", "Lost the owner's stay");
    for (const each of [thief, storm, copy]) {
      assert.equal(await each.viewer(), undefined);
      assert.equal(await withoutSession(each), undefined);
    }
    assert.equal(await withoutSession(thiefKept), undefined);
    assert.equal(await stranger.viewer(), "Member");

    // Once a minute: each time sends the account site a message.
    const press = async () =>
      owner.step(page, { _xfToken: field(await owner.open(page), "_xfToken") });
    const soon = await press();
    assert.equal(soon.status, 429);
    assert.match(words(await soon.text()), /less than a minute ago/u);
    assert.equal(await owner.viewer(), "Owner", "The limit signed them out");
    // XenForo ends a session when this date changes, so log in again.
    await fixture("age-password", "Owner", "61");
    await owner.logIn("Owner");
    const later = await press();
    assert.equal(later.status, 200);
  },

  "29. Someone who joins too slowly starts again, with nothing made":
    async () => {
      const browser = new Browser(password);
      const page = await browser.arrive("sub-Slow");
      const join = () =>
        browser.open(`${connect}register`, {
          _xfToken: field(page, "_xfToken"),
          _xfRedirect: `${forum}/`,
          username: "Slow",
          email: "slow@example.com",
          accept: "1",
          timezone: "America/Los_Angeles",
        });
      await fixture("age-answer", "1800");
      assert.match(words(await join()), /That took too long/u);
      assert.equal(await exists("Slow"), false);
      const again = await browser.arrive("sub-Slow");
      assert.match(again, /name="email"/u);
      await join();
      assert.deepEqual(await linksOf("Slow"), ["sub-Slow"]);
    },

  "30. An answer kept from before a link was removed signs nobody in":
    async () => {
      const id = String(await memberId("Kept"));
      await fixture("unlink", "Kept");
      // The account site names the member before the forum has the link.
      await change("sub-Kept", { member: id });
      const kept = new Browser(password);
      assert.match(await kept.signIn("sub-Kept"), /only need to do this once/u);
      const thief = new Browser(password);
      await thief.logIn("Kept");
      await confirmLink(thief, await thief.arrive("sub-Kept"));
      assert.deepEqual(await linksOf("Kept"), ["sub-Kept"]);

      await change("sub-Kept", { unlink: "1" });
      const owner = new Browser(password);
      await owner.logIn("Kept");
      const page = `${forum}/storm-sign-out-others/`;
      const token = field(await owner.open(page), "_xfToken");
      await owner.open(page, { _xfToken: token });
      await changePassword(owner);
      assert.equal(await thief.viewer(), undefined);

      for (const address of [connect, `${connect}?setup=1`, connect]) {
        await kept.open(address);
        assert.equal(await kept.viewer(), undefined, address);
        assert.equal(kept.cookies.has("storm_user"), false, address);
      }
    },

  "31. Nobody signs in through a link the account site does not confirm":
    async () => {
      for (const status of ["-1", "401", "403", "409", "429", "503"]) {
        await change("sub-Linked", { "fail-report": status });
        await assertRefused("sub-Linked", "did not confirm this link");
      }
      assert.match(await takeErrors(), /link report: no answer/u);
      await change("sub-Linked", {});
      const browser = new Browser(password);
      await browser.signIn("sub-Linked");
      assert.equal(await browser.viewer(), "Linked");
    },

  "32. A pause or an outage before the last step gets a clear message":
    async () => {
      await takeErrors();
      const late = await attempt("401", "61");
      assert.ok(late.status < 500, late.page);
      assert.match(late.page, /That took too long/u);
      assert.equal(await takeErrors(), "", "An old answer is not a fault");
      for (const failure of ["401", "503", "-1"]) {
        const down = await attempt(failure, "0");
        assert.ok(down.status < 500, down.page);
        assert.match(down.page, /did not answer.+request one by email/u);
        const recorded = await takeErrors();
        assert.match(recorded, /did not say who signed in/u);
        if (failure !== "-1") assert.ok(recorded.includes(failure), recorded);
      }
      // A reply without an account is a fault, not an outage.
      const broken = await attempt("-2", "0");
      assert.equal(broken.status, 500);

      const browser = new Browser(password);
      await browser.signIn("sub-Linked");
      assert.equal(await browser.viewer(), "Linked");
    },
};
