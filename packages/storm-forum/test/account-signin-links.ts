import assert from "node:assert/strict";
import { Browser, connect, field, forum } from "./account-signin-browser.ts";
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
} from "./account-signin-fixture.ts";

const gone = "The forum account linked to this Storm account no longer exists.";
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
    await change("sub-Reported", { "fail-report": "503" });
    const report = {
      report: { sub: "sub-Reported", member: await memberId("Reported") },
    };
    const first = new Browser(password);
    await first.signIn("sub-Reported");
    assert.equal(await first.viewer(), "Reported", "A late report blocked it");
    assert.deepEqual(await reports(), [report]);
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
    await change("sub-Reported", {});
    await new Browser(password).signIn("sub-Reported");
    assert.deepEqual(await reports(), [report]);
    await new Browser(password).signIn("sub-Reported");
    assert.deepEqual(await reports(), [], "Reported a link twice");

    // The account site says no, so the forum must not keep the link.
    await fixture("unlink", "Refused");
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

    // Linking it again means removing the old link here, then the forum password.
    const member = new Browser(password);
    await member.logIn("Unlinked");
    const settings = `${forum}/account/connected-accounts/`;
    await member.open(`${settings}storm_account/disassociate`, {
      _xfToken: field(await member.open(settings), "_xfToken"),
      disassociate: "1",
    });
    const confirm = await member.arrive("sub-Unlinked");
    await confirmLink(member, confirm);
    assert.deepEqual(await linksOf("Unlinked"), [sub]);
  },

  "17. The member the account site names is signed in": async () => {
    const id = await memberId("Named");
    await fixture("unlink", "Named");
    await change("sub-Named", { member: String(id) });
    const browser = new Browser(password);
    await browser.signIn("sub-Named");
    assert.equal(await browser.viewer(), "Named");
    assert.deepEqual(await linksOf("Named"), ["sub-Named"]);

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
