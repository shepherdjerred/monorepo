import assert from "node:assert/strict";
import {
  account,
  Browser,
  connect,
  field,
  forum,
} from "./account-signin-browser.ts";
import {
  assertRefused,
  type Cases,
  change,
  confirmLink,
  events,
  exists,
  fixture,
  fixtureWithOrigin,
  inAdminPanel,
  linksOf,
  memberId,
  passStatus,
  password,
  refused,
  runJobs,
  takeErrors,
  takeMail,
} from "./account-signin-fixture.ts";

const gone = "The forum account linked to this Storm account no longer exists.";
const connectFirst = "You only need to do this once.";
const different = "This Storm account is linked to a different forum account.";
const reports = async () => {
  const seen = await events();
  return seen.filter((event) => "report" in event);
};

export const linkCases: Cases = {
  "14. A Storm sign-in gets no pass, even after staying logged in":
    async () => {
      const browser = new Browser(password);
      await browser.signIn("sub-Member");
      assert.equal(await passStatus(browser), 403);
      browser.cookies.delete("storm_session");
      assert.equal(await browser.viewer(), "Member");
      assert.equal(await passStatus(browser), 403);
      const typed = new Browser(password);
      await typed.logIn("Member");
      assert.equal(await passStatus(typed), 200);
      const bare = await typed.step(`${forum}/storm-account-pass/`);
      assert.equal(bare.headers.get("referrer-policy"), "no-referrer");
      const page = await typed.step(`${forum}/`);
      assert.equal(
        page.headers.get("referrer-policy"),
        "strict-origin-when-cross-origin",
      );
    },

  "15. The account site is told about a link": async () => {
    await events();
    const id = await memberId("Reported");
    const report = { report: { sub: "sub-Reported", member: id } };
    for (const time of ["first", "second"]) {
      const browser = new Browser(password);
      await browser.signIn("sub-Reported");
      assert.equal(await browser.viewer(), "Reported", time);
      assert.deepEqual(await reports(), [report], "Did not ask the site");
    }

    // A report that gets lost leaves a link that only the forum knows about.
    await fixture("unlink", "Reported");
    await change("sub-Reported", { unlink: "1" });
    const owner = new Browser(password);
    await owner.logIn("Reported");
    await takeErrors();
    await change("sub-Reported", { "fail-report": "503" });
    await confirmLink(owner, await owner.arrive("sub-Reported"));
    assert.match(await takeErrors(), /did not accept a link report: HTTP 503/u);
    const { sub } = await change("sub-Reported", {});
    assert.deepEqual(await linksOf("Reported"), [sub]);
    await assertRefused("sub-Reported", connectFirst);

    await reports();
    await fixture("unlink", "Silent");
    assert.equal(
      await fixtureWithOrigin(
        "http://127.0.0.1:9",
        "link",
        "Silent",
        "sub-Silent",
      ),
      true,
      "An account site that does not answer blocked the link",
    );
    // Nothing ran after that save, so only what was queued with it can send this.
    assert.match(await takeMail(), /^To: Silent <silent@example\.com>/mu);
    // The account site says no, so the forum must not keep the link.
    await fixture("unlink", "Refused");
    await change("sub-Refused", { unlink: "1" });
    const member = new Browser(password);
    await member.logIn("Refused");
    await change("sub-Refused", { "fail-report": "409" });
    await confirmLink(member, await member.arrive("sub-Refused"));
    await change("sub-Refused", {});
    assert.deepEqual(await linksOf("Refused"), []);
  },

  "16. An unlinked account stops signing in": async () => {
    await new Browser(password).signIn("sub-Unlinked");
    const { sub } = await change("sub-Unlinked", { unlink: "1" });
    const browser = new Browser(password);
    const page = await browser.arrive("sub-Unlinked");
    assert.match(page, /name="email"/u, "Was not treated as a new member");
    assert.equal(await browser.viewer(), undefined);
    assert.deepEqual(await linksOf("Unlinked"), ["sub-Unlinked"]);

    // Linking it again takes the forum password, and replaces the old link.
    const member = new Browser(password);
    await member.logIn("Unlinked");
    const confirm = await member.arrive("sub-Unlinked");
    await confirmLink(member, confirm);
    assert.deepEqual(await linksOf("Unlinked"), [sub]);

    // A second account cannot take the member while the first one has them.
    await new Browser(password).signIn("sub-Unlinked");
    const taker = new Browser(password);
    await taker.logIn("Unlinked");
    await confirmLink(taker, await taker.arrive("sub-Taker"));
    assert.deepEqual(await linksOf("Unlinked"), []);
    await assertRefused("sub-Unlinked", connectFirst);
  },

  "17. A link the account site names takes the forum password": async () => {
    const id = await memberId("Named");
    await fixture("unlink", "Named");
    await change("sub-Named", { member: String(id) });
    await assertRefused("sub-Named", connectFirst);
    assert.deepEqual(await linksOf("Named"), []);

    await takeMail();
    const member = new Browser(password);
    await member.logIn("Named");
    const page = await member.arrive("sub-Named");
    await confirmLink(member, page, "not the password");
    assert.deepEqual(await linksOf("Named"), []);
    assert.equal(await takeMail(), "");
    await confirmLink(member, await member.arrive("sub-Named"));
    assert.deepEqual(await linksOf("Named"), ["sub-Named"]);
    const mail = await takeMail();
    assert.match(mail, /^To: Named <named@example\.com>/mu);
    assert.match(mail, /^Subject: A Storm account now signs in/mu);
    assert.ok(mail.includes(`${account}/accounts/forum/remove`));
    const browser = new Browser(password);
    await browser.signIn("sub-Named");
    assert.equal(await browser.viewer(), "Named");
    assert.equal(await takeMail(), "", "Every sign-in sent an email");

    // Nobody can confirm with a password that does not exist.
    await fixture("no-password", "Named");
    await fixture("unlink", "Named");
    await browser.arrive("sub-Spare2");
    assert.deepEqual(await linksOf("Named"), []);
    await fixture("link", "Named", "sub-Named");

    await change("sub-Named", { member: String(await memberId("Member")) });
    await assertRefused("sub-Named", different);
    assert.deepEqual(await linksOf("Named"), ["sub-Named"]);
    await change("sub-Named", { member: String(id) });
  },

  "18. A merge onto a staff member gives no way in": async () => {
    await new Browser(password).signIn("sub-Merged");
    const old = await memberId("Merged");
    await inAdminPanel(
      `users/merged.${String(old)}/merge`,
      `users/merged.${String(old)}/merge`,
      { username: "Moderator" },
    );
    await runJobs();
    assert.equal(await exists("Merged"), false, "The merge did not run");
    await assertRefused("sub-Merged", gone, refused);

    await change("sub-Merged", { unlink: "1" });
    await change("sub-Merged", { member: String(await memberId("Moderator")) });
    await assertRefused("sub-Merged", refused);
  },

  "19. A deleted member cannot sign in": async () => {
    const early = new Browser(password);
    await early.signIn("sub-Deleted");
    const id = await memberId("Deleted");
    await inAdminPanel(
      `users/deleted.${String(id)}/delete`,
      `users/deleted.${String(id)}/delete`,
      { rename: "0", rename_to: "" },
    );
    assert.equal(await exists("Deleted"), false);
    assert.equal(await early.viewer(), undefined);
    await assertRefused("sub-Deleted", gone);
  },

  "20. A failed or unnamed sign-in gives a usable page": async () => {
    await change("sub-Member", { "fail-grant": "1" });
    const browser = new Browser(password);
    const response = await browser.follow(await browser.press("sub-Member"));
    assert.ok(response.status < 500, `Answered ${String(response.status)}`);
    assert.equal(await browser.viewer(), undefined);
    await browser.signIn("sub-Member");
    assert.equal(await browser.viewer(), "Member", "Trying again failed");

    await change("sub-Nobody", { unnamed: "1" });
    const unnamed = new Browser(password);
    const page = await unnamed.arrive("sub-Nobody");
    assert.match(page, /name="email"/u);
    await unnamed.open(`${connect}register`, {
      _xfToken: field(page, "_xfToken"),
      _xfRedirect: `${forum}/`,
      username: "Somebody",
      email: "somebody@example.com",
      accept: "1",
      timezone: "America/Los_Angeles",
    });
    assert.deepEqual(await linksOf("Somebody"), ["sub-Nobody"]);
  },
};
