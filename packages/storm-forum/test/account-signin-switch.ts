import assert from "node:assert/strict";
import { z } from "zod";
import { Browser, field, forum, words } from "./account-signin-browser.ts";
import {
  admin,
  type Cases,
  fixture,
  inAdminPanel,
  inContainer,
  mainPanel,
  makeAdmin,
  openPanel,
  password,
  restartForum,
} from "./account-signin-fixture.ts";

const provider = "connected-accounts/storm_account";
const on = { "options[enabled]": "1" };

/** Ticks or clears the box on the provider's page in the admin panel, and saves it. */
export const switchSignIn = async (wanted: boolean) =>
  inAdminPanel(`${provider}/edit`, `${provider}/save`, wanted ? on : {});
export async function hasSignInButton() {
  const page = await new Browser(password).open(`${forum}/login/`);
  return page.includes(provider);
}

const ProviderSchema = z.object({
  rows: z.tuple([
    z.object({
      provider_id: z.literal("storm_account"),
      provider_class: z.literal(String.raw`Storm\Forum:Provider\StormAccount`),
      options: z.enum(["[]", '{"enabled":"1"}']),
    }),
  ]),
  version: z.number(),
});
/** There is always exactly one provider. */
async function state() {
  const { rows, version } = ProviderSchema.parse(await fixture("provider"));
  return { on: rows[0].options !== "[]", version };
}
const isOn = async () => {
  const now = await state();
  return now.on;
};
const released = async () =>
  inContainer(["php", "/opt/storm-forum/runtime/addons.php"]);
/** Sends the switch with this browser's own token, or the one given. */
async function press(browser: Browser, token?: string) {
  const page = await browser.open(admin);
  const own = /data-csrf="(?<token>[^"]+)"/u.exec(page)?.groups?.["token"];
  return browser.step(`${admin}?${provider}/save`, {
    _xfToken: token ?? own ?? field(page, "_xfToken"),
    ...on,
  });
}

export const switchCases: Cases = {
  "41. Installing adds the provider, switched off": async () => {
    const installed = await state();
    assert.equal(installed.on, false);
    assert.equal(await hasSignInButton(), false);
    await released();
    assert.deepEqual(await state(), installed);
  },

  "42. Upgrading adds it switched off, or keeps it as it was": async () => {
    const { version } = await state();
    await fixture("before-upgrade", "without");
    await released();
    assert.deepEqual(await state(), { on: false, version });
    for (const chosen of [true, false]) {
      await switchSignIn(chosen);
      await fixture("before-upgrade", "with");
      assert.deepEqual(await state(), { on: chosen, version: 4_012_070 });
      await released();
      assert.deepEqual(await state(), { on: chosen, version });
      await released();
      assert.deepEqual(await state(), { on: chosen, version });
      assert.equal(await hasSignInButton(), chosen);
    }
  },

  "43. Without the forum's settings it only switches off": async () => {
    for (const missing of ["ORIGIN=", "CLIENT_SECRET=", "PASS_KEY=short"]) {
      await switchSignIn(true);
      await restartForum(`STORM_FORUM_ACCOUNT_${missing}`);
      try {
        assert.equal(await hasSignInButton(), false, missing);
        await switchSignIn(false);
        assert.equal(await isOn(), false, missing);
        await assert.rejects(
          switchSignIn(true),
          /Storm account sign-in is not configured, so it cannot be switched on\./u,
        );
        assert.equal(await isOn(), false, missing);
      } finally {
        await restartForum();
      }
    }
  },

  "44. Only an administrator who manages users can switch it": async () => {
    await makeAdmin("SwitchHelper", "help");
    await makeAdmin("SwitchManager", "user");
    const member = new Browser(password);
    await member.logIn("SwitchMember");
    const shut = await press(member);
    assert.match(words(await shut.text()), /Administrator login/u);
    const helper = await openPanel("SwitchHelper");
    const refusal = await press(helper);
    assert.equal(refusal.status, 403);
    const main = await mainPanel();
    const forged = await press(main, "0,forged");
    assert.equal(forged.status, 400);
    const linked = await main.step(
      `${admin}?${provider}/save&${new URLSearchParams(on).toString()}`,
    );
    assert.equal(linked.status, 405);
    assert.equal(await isOn(), false);
    assert.equal(await hasSignInButton(), false);

    const manager = await openPanel("SwitchManager");
    const accepted = await press(manager);
    assert.equal(accepted.status, 303);
    assert.equal(await isOn(), true);
    assert.equal(await hasSignInButton(), true);
  },
};
