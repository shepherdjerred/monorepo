import assert from "node:assert/strict";
import { z } from "zod";
import {
  account,
  Browser,
  connect,
  forum,
  oneTimeCode,
  words,
} from "./account-signin-browser.ts";
import {
  answerTwoStep,
  assertRefused,
  type Cases,
  enrolTwoStep,
  fixture,
  fixtureWithOrigin,
  inAdminPanel,
  linksOf,
  memberId,
  password,
  refused,
} from "./account-signin-fixture.ts";

/** Each way a member can become staff. Only the last goes through the member's own record. */
const promotions: Record<string, (name: string) => Promise<unknown>> = {
  "the moderators page": async (name) => {
    const id = String(await memberId(name));
    await inAdminPanel(
      `moderators/add&type=_super&username=${name}`,
      "moderators/save",
      {
        user_id: id,
        content_type: "",
        content_id: "0",
        "globalPermissions[general][banUser]": "allow",
      },
    );
  },
  "a personal permission": async (name) => {
    const page = `permissions/users/${name.toLowerCase()}.${String(await memberId(name))}/`;
    await inAdminPanel(page, `${page}save`, {
      "permissions[forum][deleteAnyPost]": "allow",
    });
  },
  "another group's permission": async (name) => {
    const group = String(await fixture("new-group", "Helpers"));
    await fixture("group", name, group);
    const page = `permissions/user-groups/helpers.${group}/`;
    await inAdminPanel(page, `${page}save`, {
      "permissions[general][viewIps]": "allow",
    });
  },
  "a permission in one forum, written to the database": (name) =>
    fixture("forum-permission", name, "forum", "deleteAnyThread", "general"),
  "a group's view of the staff forum, written to the database": async (
    name,
  ) => {
    const group = String(await fixture("new-group", "Readers"));
    await fixture("group", name, group);
    await fixture("forum-permission", group, "general", "viewNode", "staff");
  },
  "a flag on the member": (name) => fixture("flag", name, "is_moderator"),
};

/** Signs in through the Storm account and stops before opening any forum page. */
async function stopBeforeLanding(browser: Browser, subject: string) {
  let response = await browser.press(subject);
  for (let hops = 0; hops < 8; hops++) {
    const next = browser.next(response);
    assert.ok(next !== undefined, `Never signed in: ${browser.url}`);
    if (next === `${forum}/`) return;
    response = await browser.step(next);
  }
  throw new Error("Too many redirects");
}

async function checkPromotion(name: string, promote: () => Promise<unknown>) {
  const subject = `sub-${name}`;
  const browsers = {
    "stopped at the last redirect": new Browser(password),
    "opened pages": new Browser(password),
    "stayed logged in": new Browser(password),
  };
  await stopBeforeLanding(browsers["stopped at the last redirect"], subject);
  for (const other of ["opened pages", "stayed logged in"] as const) {
    await browsers[other].signIn(subject);
    assert.equal(await browsers[other].viewer(), name);
  }
  const kept = browsers["stayed logged in"];
  kept.cookies.delete("storm_session");
  assert.ok(kept.cookies.has("storm_user"));
  const [typed, typedKept] = [new Browser(password), new Browser(password)];
  for (const browser of [typed, typedKept]) await browser.logIn(name);

  await promote();

  typedKept.cookies.delete("storm_session");
  for (const [what, browser] of Object.entries(browsers)) {
    assert.equal(await browser.viewer(), undefined, `${name}: ${what}`);
    assert.equal(await browser.viewer(), undefined, `${name}: ${what}, again`);
  }
  assert.equal(await typed.viewer(), name, "Lost a password session");
  assert.equal(await typedKept.viewer(), name, "Lost a password stay");

  await assertRefused(subject, refused);

  // After the promotion: signing in with the password works in the same browser.
  const active = browsers["opened pages"];
  await active.logIn(name);
  assert.equal(await active.viewer(), name, "Password login failed");
  active.cookies.delete("storm_session");
  assert.equal(await active.viewer(), name, "Stay logged in failed");
  active.cookies.delete("storm_session");
  active.cookies.delete("storm_password_login");
  assert.equal(await active.viewer(), undefined, "Trusted XenForo's cookie");
}

/** Who a Storm session is after its member becomes staff and it gains a forged cookie. */
async function forgeStay(name: string) {
  const browser = new Browser(password);
  await browser.signIn(`sub-${name}`);
  assert.equal(await browser.viewer(), name);
  const cookie = z.string().parse(await fixture("forge-stay", name));
  await fixture("flag", name, "is_moderator");
  browser.cookies.set("storm_password_login", cookie);
  return browser.viewer();
}

/** Whether an ordinary member would be staff with one more permission in a forum. */
const withIt = (...grant: string[]) =>
  fixture("staff-with", ...grant, "Member");

export const staffCases: Cases = {
  ...Object.fromEntries(
    Object.entries(promotions).map(([way, promote], index) => [
      `8${"abcdef".charAt(index)}. Promotion by ${way} ends Storm sign-ins only`,
      async () => {
        const name = `Promoted${String(index + 1)}`;
        await checkPromotion(name, () => promote(name));
      },
    ]),
  ),

  "8g. Seeing a private forum is staff access, whoever gave it": async () => {
    for (const holder of ["Member", "2"]) {
      for (const node of ["staff", "recovery"]) {
        for (const [group, permission] of [
          ["general", "viewNode"],
          ["forum", "viewOthers"],
        ] as const) {
          const grant = [holder, group, permission, node];
          assert.equal(await withIt(...grant), true, grant.join(" "));
        }
      }
      for (const permission of ["viewOthers", "postThread"]) {
        const grant = [holder, "forum", permission, "general"];
        assert.equal(await withIt(...grant), false, grant.join(" "));
      }
      const post = [holder, "forum", "postThread", "recovery"];
      assert.equal(await withIt(...post), false, post.join(" "));
    }
  },

  "9. Promotion while the two-step page is open": async () => {
    for (const [name, viaStorm] of [
      ["PromptStorm", true],
      ["PromptTyped", false],
    ] as const) {
      const { secret, backup } = await enrolTwoStep(name);
      const browser = new Browser(password);
      const page = viaStorm
        ? await browser.arrive(`sub-${name}`)
        : await browser.logIn(name);
      assert.match(words(page), /Two-step verification required/u);
      await fixture("flag", name, "is_moderator");
      await answerTwoStep(browser, page, oneTimeCode(secret, 1));
      const expected = viaStorm ? undefined : name;
      assert.equal(await browser.viewer(), expected, name);
      browser.cookies.delete("storm_session");
      // XenForo asks for a code again here, unless the visitor is a guest to it.
      const kept = await browser.open(`${forum}/`);
      if (!viaStorm) await answerTwoStep(browser, kept, backup, "backup");
      assert.equal(await browser.viewer(), expected, `${name} stayed`);
    }
  },

  "10. A password step cannot be finished by a Storm sign-in": async () => {
    const { secret } = await enrolTwoStep("PromptMixed");
    const browser = new Browser(password);
    await browser.logIn("PromptMixed");
    const page = await browser.arrive("sub-PromptMixed");
    await answerTwoStep(browser, page, oneTimeCode(secret, 1));
    assert.equal(await browser.viewer(), "PromptMixed");
    await fixture("flag", "PromptMixed", "is_moderator");
    assert.equal(await browser.viewer(), undefined);
  },

  "10b. Only a real password makes a stay that counts": async () => {
    await fixture("no-password", "Passwordless");
    assert.equal(await forgeStay("Passwordless"), undefined);
    // Proves the forgery is well made: with the password hash itself it works.
    assert.equal(await forgeStay("Hashed"), "Hashed");
  },

  "11. Nothing breaks without a session or without the sign-in": async () => {
    for (const origin of [account, ""]) {
      assert.deepEqual(
        await fixtureWithOrigin(origin, "contexts", "Moderator"),
        {
          command: "Moderator",
          asMember: "Moderator",
        },
      );
    }
    // Off, but used before: staff without a proven session stay guests.
    assert.deepEqual(await fixtureWithOrigin("", "public", "Moderator"), {
      visitor: "",
      origin: null,
    });
    for (const page of ["/api/", "/job.php"]) {
      const { status } = await new Browser(password).step(forum + page);
      assert.ok(status < 500, `${page} answered ${String(status)}`);
    }
  },

  "12. Sign-in stays off without what it needs": async () => {
    for (const origin of [
      "http://account.example.com",
      "https://account.example.com/",
      "https://account.example.com:8443",
      "https://user@account.example.com",
    ]) {
      assert.equal(await fixtureWithOrigin(origin, "origin"), null, origin);
    }
    const exact = "https://account.example.com";
    assert.equal(await fixtureWithOrigin(exact, "origin"), exact);
    assert.equal(await fixtureWithOrigin(exact, "origin", "4011770"), null);
  },

  "13. A staff member cannot link a Storm account later": async () => {
    const browser = new Browser(password);
    await browser.logIn("Promoted1");
    await fixture("unlink", "Promoted1");
    const page = await browser.signIn("sub-Later");
    assert.ok(page.includes(refused));
    await browser.open(connect);
    assert.deepEqual(await linksOf("Promoted1"), []);
  },
};
