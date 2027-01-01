import assert from "node:assert/strict";
import {
  account,
  Browser,
  connect,
  field,
  forum,
  words,
} from "./account-signin-browser.ts";
import {
  type Cases,
  fixture,
  fixtureWithOrigin,
  linksOf,
  passStatus,
  password,
} from "./account-signin-fixture.ts";
import { Passkey, secureForum } from "./account-signin-passkey.ts";

const addPage = `${forum}/account/passkey/add`;
const removal = `${account}/accounts/forum/remove`;
const needsPassword = /Request a forum password/u;

async function addPasskey(name: string) {
  const owner = new Browser(password, true);
  await owner.logIn(name);
  let html = await owner.open(addPage);
  html = await owner.open(`${forum}/login/password-confirm`, {
    _xfToken: field(html, "_xfToken"),
    _xfRedirect: addPage,
    password,
  });
  const passkey = new Passkey();
  const challenge = field(html, "webauthn_challenge");
  await owner.open(addPage, {
    _xfToken: field(html, "_xfToken"),
    passkey_name: "Fixture",
    webauthn_challenge: challenge,
    webauthn_payload: passkey.register(challenge),
  });
  return passkey;
}

async function signInWith(passkey: Passkey, name: string) {
  const browser = new Browser(password, true);
  const html = await browser.open(`${forum}/login/`);
  const challenge = field(html, "webauthn_challenge");
  await browser.open(`${forum}/login/login`, {
    _xfToken: field(html, "_xfToken"),
    webauthn_challenge: challenge,
    webauthn_payload: passkey.answer(challenge),
  });
  assert.equal(await browser.viewer(), name, "The passkey did not sign in");
  return browser;
}

/** Passkeys need https, so the forum says it is on https while this runs. */
async function onHttps(run: () => Promise<void>) {
  await fixture("board-url", secureForum);
  try {
    await run();
  } finally {
    await fixture("board-url", forum);
  }
}

export const passkeyCases: Cases = {
  "21. A passkey login counts like a password login": async () => {
    let browser: Browser | undefined;
    await onHttps(async () => {
      // First, because adding a passkey turns on two-step verification.
      const storm = new Browser(password, true);
      await storm.signIn("sub-Keyed");
      assert.equal(await storm.viewer(), "Keyed");
      const passkey = await addPasskey("Keyed");
      browser = await signInWith(passkey, "Keyed");

      await fixture("flag", "Keyed", "is_moderator");
      assert.equal(await browser.viewer(), "Keyed", "Lost a passkey session");
      assert.equal(await storm.viewer(), undefined, "Kept a Storm session");
      await signInWith(passkey, "Keyed");
    });
    assert.ok(browser !== undefined);
    assert.equal(await passStatus(browser), 200);
  },

  "22. A Storm sign-in finished with a passkey does not count": async () => {
    await onHttps(async () => {
      // Adding a passkey turns on two-step verification.
      const passkey = await addPasskey("KeyedTwoStep");
      const browser = new Browser(password, true);
      await browser.arrive("sub-KeyedTwoStep");
      const page = await browser.open(
        `${forum}/login/two-step?provider=passkey`,
      );
      const challenge = field(page, "webauthn_challenge");
      await browser.open(`${forum}/login/two-step`, {
        _xfToken: field(page, "_xfToken"),
        _xfRedirect: `${forum}/`,
        confirm: "1",
        provider: "passkey",
        webauthn_challenge: challenge,
        webauthn_payload: passkey.answer(challenge),
      });
      assert.equal(await browser.viewer(), "KeyedTwoStep");
      await fixture("flag", "KeyedTwoStep", "is_moderator");
      assert.equal(await browser.viewer(), undefined);
    });
  },

  "23. A passkey needs a forum password first": async () => {
    await onHttps(async () => {
      await fixture("no-password", "Bare");
      const browser = new Browser(password, true);
      await browser.signIn("sub-Bare");
      assert.equal(await browser.viewer(), "Bare");
      for (const page of [
        "/account/passkey/add",
        "/account/Passkey/Add/",
        "/account//passkey/add",
        "/account/passkey-add",
        "/index.php?account/passkey/add",
      ]) {
        const response = await browser.step(forum + page);
        assert.equal(response.status, 403, page);
        assert.match(words(await response.text()), needsPassword);
      }
      // One that got in some other way still gives no staff access.
      const passkey = await addPasskey("Keyless");
      await fixture("no-password", "Keyless");
      const keyed = await signInWith(passkey, "Keyless");
      await fixture("flag", "Keyless", "is_moderator");
      assert.equal(await keyed.viewer(), undefined);
    });
    assert.deepEqual(
      await fixtureWithOrigin("", "refusal", "Keyless", "PasskeyAdd"),
      await fixture("refusal", "Keyless", "PasskeyAdd"),
      "Turning sign-in off opened the page",
    );
  },

  "24. Only the account site ends a link": async () => {
    const browser = new Browser(password);
    await browser.logIn("Linked");
    const settings = `${forum}/account/connected-accounts/`;
    const html = await browser.open(settings);
    assert.ok(html.includes(`href="${removal}"`));
    const security = await browser.open(`${forum}/account/security`);
    assert.ok(security.includes(`href="${removal}"`));
    for (const page of [
      "storm_account/disassociate",
      "storm_account/Disassociate/",
      "STORM_ACCOUNT/disassociate",
    ]) {
      const response = await browser.step(settings + page, {
        _xfToken: field(html, "_xfToken"),
        disassociate: "1",
      });
      assert.equal(response.status, 403, page);
      assert.ok(words(await response.text()).includes(removal));
      assert.deepEqual(await linksOf("Linked"), ["sub-Linked"], page);
    }
    // A form from another site has no valid token, so it must not drop the link.
    for (const token of ["", "0,forged"]) {
      await browser.step(`${connect}?setup=1`, { _xfToken: token });
      assert.deepEqual(await linksOf("Linked"), ["sub-Linked"], "Dropped it");
    }
  },
};
