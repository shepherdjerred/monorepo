import assert from "node:assert/strict";
import { z } from "zod";
import { capture } from "#scripts/capture.ts";
import {
  account,
  Browser,
  field,
  forum,
  oneTimeCode,
  words,
} from "./account-signin-browser.ts";

export type Cases = Record<string, () => Promise<void>>;
export const refused = "Staff must sign in with their forum password.";

const container = z.string().parse(Bun.argv[2]);

export async function inContainer(
  args: string[],
  environment: string[] = [],
  flags: string[] = [],
) {
  const { out, err, code } = await capture([
    "docker",
    "exec",
    ...flags,
    ...environment.flatMap((entry) => ["-e", entry]),
    "-w",
    "/app/forum",
    container,
    ...args,
  ]);
  if (code !== 0) throw new Error(`Fixture command failed: ${err}${out}`);
  return out.trim();
}
const command = (args: string[]) => [
  "php",
  "/opt/storm-forum/test/account-signin.php",
  ...args,
];
export const fixture = async (...args: string[]): Promise<unknown> =>
  JSON.parse(await inContainer(command(args)));
/** The same command in a forum given another account site. An empty one turns sign-in off. */
export const fixtureWithOrigin = async (
  origin: string,
  ...args: string[]
): Promise<unknown> =>
  JSON.parse(
    await inContainer(command(args), [`STORM_FORUM_ACCOUNT_ORIGIN=${origin}`]),
  );

export const password = await inContainer(["printenv", "FIXTURE_PASSWORD"]);
const adminPassword = await inContainer(["printenv", "ADMIN_PASSWORD"]);

/** An empty one is `[]`. */
const LinksCopySchema = z.union([
  z.record(z.string(), z.unknown()),
  z.tuple([]),
]);
const ShownSchema = z.object({
  profile: z.array(z.object({ connected_accounts: z.string() })),
  user: z.object({ user_id: z.number(), user_state: z.string() }).nullable(),
  links: z.array(z.object({ provider_key: z.string() })),
});
export const shown = async (name: string) =>
  ShownSchema.parse(await fixture("show", name));
export const memberId = async (name: string) => {
  const { user } = await shown(name);
  assert.ok(user !== null, `No such member: ${name}`);
  return user.user_id;
};
export const linksOf = async (name: string) => {
  const { links, profile } = await shown(name);
  // The member's profile keeps a JSON copy of their links.
  const copies = profile.flatMap((row) =>
    Object.keys(LinksCopySchema.parse(JSON.parse(row.connected_accounts))),
  );
  assert.equal(links.length, copies.length, `${name}'s profile disagrees`);
  return links.map((link) => link.provider_key);
};

export const events = async () => {
  const response = await fetch(`${account}/fixture/events`);
  return z
    .array(z.record(z.string(), z.unknown()))
    .parse(await response.json());
};
/** Changes an account on the account site, and how its next answers fail. */
export const change = async (name: string, options: Record<string, string>) => {
  const query = new URLSearchParams({ account: name, ...options });
  const response = await fetch(`${account}/fixture/change?${String(query)}`);
  return z
    .object({ sub: z.string(), member: z.number().nullable() })
    .parse(await response.json());
};

/** Runs a command as root in the forum's container. */
const asRoot = async (script: string) =>
  inContainer(["sh", "-c", script], [], ["-u", "0"]);
/** Starts a mail server that keeps what the forum sends. */
export async function startMail() {
  await inContainer(
    ["php", "/opt/storm-forum/test/mail-fixture.php"],
    [],
    ["-d", "-u", "0"],
  );
}
const takeFile = async (file: string) =>
  asRoot(`if [ -f ${file} ]; then cat ${file}; rm ${file}; fi`);
/** What the forum has sent since the last call, after its queued jobs have run. */
export async function takeMail() {
  await inContainer(["php", "cmd.php", "xf:run-jobs"]);
  return takeFile("/tmp/storm-forum/mail.txt");
}
/** What the add-on has recorded for the error importer since the last call. */
export const takeErrors = async () =>
  takeFile("/var/lib/storm-forum/addon-errors.ndjson");

async function untilForumAnswers(running: boolean) {
  for (let attempt = 0; attempt < 2000; attempt++) {
    const { status } = await fetch(`${forum}/login/`);
    if (status < 500 === running) return;
  }
  throw new Error(`PHP did not ${running ? "start" : "stop"}`);
}
/** Starts PHP again with other settings, as a new release would. */
export async function restartForum(...settings: string[]) {
  await asRoot(
    "for p in /proc/[0-9]*; do if grep -qa '^php-fpm: master' $p/cmdline; then kill -QUIT ${p#/proc/}; fi; done",
  );
  await untilForumAnswers(false);
  await inContainer(
    ["php-fpm", "--fpm-config", "/opt/storm-forum/runtime/fpm.conf"],
    settings,
    ["-d"],
  );
  await untilForumAnswers(true);
}

export async function exists(name: string) {
  const { user } = await shown(name);
  return user !== null;
}
export async function passStatus(browser: Browser) {
  const { status } = await askForPass(browser);
  return status;
}
/** Tries a Storm sign-in in a clean browser that must end with this message and nobody signed in. */
export async function assertRefused(subject: string, ...messages: string[]) {
  const browser = new Browser(password);
  const page = await browser.signIn(subject);
  assert.ok(
    messages.some((message) => page.includes(message)),
    page,
  );
  assert.equal(await browser.viewer(), undefined, subject);
}

/** Runs the jobs the admin panel starts, which its page would otherwise run step by step. */
export const runJobs = async () =>
  inContainer(["php", "cmd.php", "xf:run-jobs", "--manual-only"]);

export const askForPass = async (browser: Browser) =>
  browser.follow(await browser.step(`${account}/login/forum`));

/** Confirms a link with the forum password, on the page that asks for it. */
export async function confirmLink(
  browser: Browser,
  page: string,
  secretWord = password,
) {
  const action = /action="(?<path>[^"]*\/associate)"/u.exec(page)?.groups?.[
    "path"
  ];
  assert.ok(action !== undefined, "The forum did not ask to confirm the link");
  return browser.open(forum + action, {
    _xfToken: field(page, "_xfToken"),
    password: secretWord,
  });
}

/** Turns on two-step verification with an app. Uses the current code, so answer with the next. */
export async function enrolTwoStep(name: string, secretWord = password) {
  const owner = new Browser(secretWord);
  await owner.logIn(name);
  let html = await owner.open(`${forum}/account/two-step`);
  html = await owner.open(`${forum}/login/password-confirm`, {
    _xfToken: field(html, "_xfToken"),
    _xfRedirect: `${forum}/account/two-step`,
    password: secretWord,
  });
  html = await owner.open(`${forum}/account/two-step/totp/enable`, {
    _xfToken: field(html, "_xfToken"),
  });
  const secret = /secret=(?<secret>[A-Z2-7]+)/u.exec(decodeURIComponent(html))
    ?.groups?.["secret"];
  assert.ok(secret !== undefined, "The forum showed no two-step secret");
  await owner.open(`${forum}/account/two-step/totp/enable`, {
    _xfToken: field(html, "_xfToken"),
    step: "confirm",
    code: oneTimeCode(secret),
  });
  const codes = await owner.open(`${forum}/account/two-step/backup/manage`);
  const backup = /<li><div>(?<code>[\d ]{9,})</u.exec(codes)?.groups?.["code"];
  assert.ok(backup !== undefined, "The forum showed no backup codes");
  return { secret, backup };
}

/** Answers the two-step page this browser was last shown. */
export const answerTwoStep = async (
  browser: Browser,
  page: string,
  code: string,
  provider = "totp",
) =>
  browser.open(`${forum}/login/two-step`, {
    _xfToken: field(page, "_xfToken"),
    _xfRedirect: `${forum}/`,
    confirm: "1",
    provider,
    remember: "1",
    code,
  });

export const admin = `${forum}/admin.php`;
let panel: Promise<Browser> | undefined;
/** Logs an administrator in to the admin panel. Works once for each of them. */
export async function openPanel(name: string, secretWord = password) {
  const { secret } = await enrolTwoStep(name, secretWord);
  const browser = new Browser(secretWord);
  let html = await browser.open(`${admin}?login/`);
  html = await browser.open(`${admin}?login/login`, {
    _xfToken: field(html, "_xfToken"),
    _xfRedirect: admin,
    login: name,
    password: secretWord,
  });
  html = await browser.open(`${admin}?login/two-step`, {
    _xfToken: field(html, "_xfToken"),
    _xfRedirect: admin,
    confirm: "1",
    provider: "totp",
    code: oneTimeCode(secret, 1),
  });
  assert.doesNotMatch(html, /name="code"/u, "The admin panel stayed shut");
  return browser;
}

export const mainPanel = async () =>
  (panel ??= openPanel("StormLocalAdmin", adminPassword));
/** Lets a member in to the admin panel, with one permission there. */
export const makeAdmin = async (username: string, permission: string) =>
  inAdminPanel("admins/add", "admins/0/save", {
    visitor_password: adminPassword,
    username,
    is_super_admin: "0",
    "permission_cache[]": permission,
  });

/** Sends one form in the forum's admin panel, as an administrator would. */
export async function inAdminPanel(
  form: string,
  action: string,
  values: Record<string, string>,
) {
  const browser = await mainPanel();
  const html = await browser.open(`${admin}?${form}`);
  const done = await browser.step(`${admin}?${action}`, {
    _xfToken: field(html, "_xfToken"),
    ...values,
  });
  if (done.status !== 303) {
    throw new Error(
      `${action} answered ${String(done.status)}: ${words(await done.text()).slice(-600)}`,
    );
  }
}
